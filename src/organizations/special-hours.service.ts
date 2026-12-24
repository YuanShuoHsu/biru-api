import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  or,
} from 'drizzle-orm';

import { PICKUP_ADVANCE_DAYS } from '../common/constants/pickup.js';
import {
  DAY_MS,
  platformDateString,
  platformMidnight,
} from '../common/constants/timezone.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import {
  openingCalendar,
  specialHoursOn,
} from '../common/utils/opening-hours.js';
import {
  findSpecialHours,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { pgErrorCode } from '../common/utils/pg-errors.js';
import { order } from '../db/schema/orders.js';
import {
  organization,
  organizationSpecialHours,
} from '../db/schema/organizations.js';
import { refund } from '../db/schema/refunds.js';
import { reservation } from '../db/schema/reservations.js';
import {
  WAITLIST_ACTIVE_STATUSES,
  waitlistTicket,
} from '../db/schema/waitlist.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import { getRefundChannel } from '../orders/order-transitions.js';
import { OrdersService } from '../orders/orders.service.js';
import { pickupHoursError } from '../orders/pickup-hours.js';
import { AdminReservationsService } from '../reservations/admin-reservations.service.js';
import { BOOKING_HORIZON_DAYS } from '../reservations/reservation-rules.js';
import { closedBySpecialHours } from '../reservations/special-hours-closure.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';
import {
  formatTicketNumber,
  isClosedTodayBySpecialHours,
} from '../waitlist/waitlist-rules.js';

import type {
  ProcessSpecialHoursAffectedDto,
  SpecialHoursAffectedDto,
  SpecialHoursAffectedOrderDto,
  SpecialHoursAffectedReservationDto,
  SpecialHoursProcessResponseDto,
  SpecialHoursProcessResultDto,
  SpecialHoursProcessStatus,
} from './dto/special-hours-affected.dto.js';

import type {
  CreateSpecialHoursDto,
  SpecialHoursDto,
  UpdateSpecialHoursDto,
} from './dto/special-hours.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './organization-errors.js';

type AffectedPermissions = {
  orders: boolean;
  reservations: boolean;
  waitlist: boolean;
};

type AffectingOrganization = {
  id: string;
  openingHours: string | null;
};

const codeOf = (error: unknown): string | undefined => {
  if (!(error instanceof HttpException)) return undefined;

  const response = error.getResponse();
  const code =
    typeof response === 'object' && (response as { code?: unknown }).code;

  return typeof code === 'string' ? code : undefined;
};

type SpecialHoursRows = Awaited<ReturnType<typeof findSpecialHours>>;

const closedPickup = (
  org: AffectingOrganization,
  specialHours: SpecialHoursRows,
) => {
  const calendar = openingCalendar(org.openingHours, specialHours);

  return (pickupTime: Date) =>
    [pickupTime, new Date(pickupTime.getTime() - DAY_MS)].some(
      (date) => specialHoursOn(specialHours, platformDateString(date)).length,
    ) && !!pickupHoursError(calendar, pickupTime);
};

interface SpecialHoursRange {
  validFrom: string;
  validThrough: string;
}

const endsEarly = (existing: SpecialHoursRange, next: SpecialHoursRange) =>
  existing.validThrough >= platformDateString(new Date()) &&
  next.validFrom === existing.validFrom;

@Injectable()
export class SpecialHoursService {
  private readonly logger = new Logger(SpecialHoursService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ordersService: OrdersService,
    private readonly refundService: EcpayOrderRefundService,
    private readonly waitlistService: WaitlistService,
    private readonly adminReservationsService: AdminReservationsService,
  ) {}

  async findUpcoming(organizationId: string): Promise<SpecialHoursDto[]> {
    return this.db.query.organizationSpecialHours.findMany({
      where: and(
        eq(organizationSpecialHours.organizationId, organizationId),
        gte(
          organizationSpecialHours.validThrough,
          platformDateString(new Date()),
        ),
      ),
      orderBy: asc(organizationSpecialHours.validFrom),
    });
  }

  async findAffected(
    organizationSlug: string,
    { orders, reservations, waitlist }: AffectedPermissions,
  ): Promise<SpecialHoursAffectedDto> {
    const { org, specialHours } = await this.findAffecting(organizationSlug);
    const now = new Date();

    return {
      ...(orders && (await this.findAffectedOrders(org, specialHours, now))),
      ...(waitlist && {
        waitlistTickets: await this.findAffectedTickets(org, specialHours, now),
      }),
      ...(reservations && {
        reservations: await this.findAffectedReservations(
          org,
          specialHours,
          now,
        ),
      }),
    };
  }

  async processAffected(
    organizationSlug: string,
    {
      orderIds = [],
      reservationIds = [],
      ticketIds = [],
    }: ProcessSpecialHoursAffectedDto,
    { orders, reservations, waitlist }: AffectedPermissions,
    operatorId: string | undefined,
    idempotencyKey: string | null,
  ): Promise<SpecialHoursProcessResponseDto> {
    if (
      (orderIds.length && !orders) ||
      (reservationIds.length && !reservations) ||
      (ticketIds.length && !waitlist)
    )
      throw accessForbiddenError();

    const { org } = await this.findAffecting(organizationSlug);
    const result: SpecialHoursProcessResponseDto = {
      orders: [],
      reservations: [],
      waitlistTickets: [],
    };

    for (const id of orderIds)
      result.orders.push(
        await this.settleFailure(id, () =>
          this.processOrder(organizationSlug, id, operatorId),
        ),
      );

    for (const id of ticketIds)
      result.waitlistTickets.push(
        await this.settleFailure(id, async () => {
          const { org, specialHours } =
            await this.findAffecting(organizationSlug);
          const [ticket] = await this.findAffectedTickets(
            org,
            specialHours,
            new Date(),
            id,
          );
          if (!ticket) return this.previousTicketOutcome(org.id, id);

          try {
            await this.waitlistService.cancelForStoreClosed(
              organizationSlug,
              id,
            );
          } catch (error) {
            if (codeOf(error) === 'waitlistTransitionInvalid')
              return this.previousTicketOutcome(org.id, id);
            throw error;
          }

          return 'cancelled';
        }),
      );

    for (const id of reservationIds)
      result.reservations.push(
        await this.settleFailure(id, async () => {
          const { org, specialHours } =
            await this.findAffecting(organizationSlug);
          const [affected] = await this.findAffectedReservations(
            org,
            specialHours,
            new Date(),
            id,
          );

          return (affected &&
            (await this.adminReservationsService.cancelForStoreClosed(
              org.id,
              id,
            ))) ||
            (await this.isReservationStoreClosed(org.id, id))
            ? 'cancelled'
            : 'skipped';
        }),
      );

    this.logger.log(
      `特殊營業日批次處理 ${org.id}（Idempotency-Key ${idempotencyKey ?? '無'}）：${JSON.stringify(result)}`,
    );

    return result;
  }

  private async processOrder(
    organizationSlug: string,
    id: string,
    operatorId: string | undefined,
  ): Promise<SpecialHoursProcessStatus> {
    const { org, specialHours } = await this.findAffecting(organizationSlug);
    const { manualRefundOrders, refundOrders, unpaidOrders } =
      await this.findAffectedOrders(org, specialHours, new Date(), id);

    if (unpaidOrders.length) {
      await this.ordersService.applyTransitions(
        organizationSlug,
        [id],
        'OrderCancelled',
        'storeClosed',
      );

      return 'cancelled';
    }
    if (manualRefundOrders.length) return 'manualRefundRequired';

    if (!refundOrders.length)
      return this.previousOrderOutcome(org, specialHours, id);

    try {
      const { status } = await this.refundService.refundOrder(
        organizationSlug,
        id,
        { reasonCode: 'storeClosed' },
        operatorId,
      );

      return status === 'settled' ? 'refunded' : 'refundPending';
    } catch (error) {
      const code = codeOf(error);
      if (code === 'resultUnknown') return 'refundPending';
      if (code === 'alreadyRefunded' || code === 'nothingToRefund')
        return this.previousOrderOutcome(org, specialHours, id);
      throw error;
    }
  }

  private async previousOrderOutcome(
    org: AffectingOrganization,
    specialHours: SpecialHoursRows,
    orderId: string,
  ): Promise<SpecialHoursProcessStatus> {
    const [previous] = await this.db
      .select({ status: refund.status })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .where(
        and(
          eq(refund.orderId, orderId),
          eq(order.sellerId, org.id),
          eq(refund.reasonCode, 'storeClosed'),
        ),
      )
      .orderBy(desc(refund.createdAt))
      .limit(1);
    if (previous)
      return previous.status === 'settled' ? 'refunded' : 'refundPending';

    const cancelled = await this.db.query.order.findFirst({
      where: and(
        eq(order.id, orderId),
        eq(order.sellerId, org.id),
        eq(order.mode, 'pickup'),
        eq(order.orderStatus, 'OrderCancelled'),
        isNull(order.paymentDate),
        gte(order.pickupTime, new Date(platformMidnight(Date.now()))),
      ),
      columns: { pickupTime: true },
    });

    return cancelled?.pickupTime &&
      closedPickup(org, specialHours)(cancelled.pickupTime)
      ? 'cancelled'
      : 'skipped';
  }

  private async previousTicketOutcome(
    organizationId: string,
    ticketId: string,
  ): Promise<SpecialHoursProcessStatus> {
    const cancelled = await this.db.query.waitlistTicket.findFirst({
      where: and(
        eq(waitlistTicket.id, ticketId),
        eq(waitlistTicket.organizationId, organizationId),
        eq(waitlistTicket.status, 'cancelled'),
        eq(waitlistTicket.cancelReason, 'storeClosed'),
      ),
      columns: { id: true },
    });

    return cancelled ? 'cancelled' : 'skipped';
  }

  private async isReservationStoreClosed(
    organizationId: string,
    reservationId: string,
  ): Promise<boolean> {
    const cancelled = await this.db.query.reservation.findFirst({
      where: and(
        eq(reservation.id, reservationId),
        eq(reservation.organizationId, organizationId),
        eq(reservation.cancelReason, 'storeClosed'),
      ),
      columns: { id: true },
    });

    return !!cancelled;
  }

  private async settleFailure(
    id: string,
    process: () => Promise<SpecialHoursProcessStatus>,
  ): Promise<SpecialHoursProcessResultDto> {
    try {
      return { id, status: await process() };
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.logger.error(`特殊營業日批次處理 ${id} 失敗`, error);

        return { id, status: 'failed' };
      }

      const response = error.getResponse();
      const { message } =
        typeof response === 'object'
          ? (response as { message?: unknown })
          : { message: response };
      const code = codeOf(error);

      return {
        id,
        status: 'failed',
        ...(code && { code }),
        ...(typeof message === 'string' && { message }),
      };
    }
  }

  private async findAffecting(organizationSlug: string) {
    const org = await this.db.query.organization.findFirst({
      where: eq(organization.slug, organizationSlug),
      columns: { id: true, openingHours: true },
    });
    if (!org) throw organizationNotFoundError();

    const now = new Date();
    const specialHours = await findSpecialHours(
      this.db,
      org.id,
      new Date(now.getTime() - DAY_MS),
      new Date(
        now.getTime() +
          (Math.max(PICKUP_ADVANCE_DAYS, BOOKING_HORIZON_DAYS) + 2) * DAY_MS,
      ),
    );

    return { org, specialHours };
  }

  private async findAffectedTickets(
    org: AffectingOrganization,
    specialHours: SpecialHoursRows,
    now: Date,
    ticketId?: string,
  ) {
    if (!isClosedTodayBySpecialHours(org.openingHours, specialHours, now))
      return [];

    return (
      await this.db.query.waitlistTicket.findMany({
        where: and(
          eq(waitlistTicket.organizationId, org.id),
          eq(waitlistTicket.serviceDate, platformDateString(now)),
          inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
          ticketId ? eq(waitlistTicket.id, ticketId) : undefined,
        ),
        columns: {
          calledAt: true,
          createdAt: true,
          email: true,
          id: true,
          name: true,
          number: true,
          partySize: true,
          phoneNumber: true,
          prefix: true,
          status: true,
        },
        orderBy: asc(waitlistTicket.createdAt),
      })
    ).map(({ number, prefix, ...ticket }) => ({
      ...ticket,
      ticketNumber: formatTicketNumber(prefix, number),
    }));
  }

  private async findAffectedReservations(
    org: AffectingOrganization,
    specialHours: SpecialHoursRows,
    now: Date,
    reservationId?: string,
  ): Promise<SpecialHoursAffectedReservationDto[]> {
    if (!specialHours.length) return [];

    const booked = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.organizationId, org.id),
        reservationId ? eq(reservation.id, reservationId) : undefined,
        eq(reservation.status, 'booked'),
        gt(reservation.endAt, now),
      ),
      columns: {
        endAt: true,
        id: true,
        name: true,
        partySize: true,
        phoneNumber: true,
        startAt: true,
      },
      with: { tables: { columns: { tableNumber: true } } },
      orderBy: asc(reservation.startAt),
    });

    return booked
      .filter(closedBySpecialHours(org.openingHours, specialHours))
      .map(({ tables, ...found }) => ({
        ...found,
        tableNumbers: tables
          .map(({ tableNumber }) => tableNumber)
          .toSorted((a, b) => a - b),
      }));
  }

  private async findAffectedOrders(
    org: AffectingOrganization,
    specialHours: SpecialHoursRows,
    now: Date,
    orderId?: string,
  ) {
    const affected = {
      manualRefundOrders: [] as SpecialHoursAffectedOrderDto[],
      refundOrders: [] as SpecialHoursAffectedOrderDto[],
      unpaidOrders: [] as SpecialHoursAffectedOrderDto[],
    };
    if (!specialHours.length) return affected;

    const pickups = await this.db.query.order.findMany({
      where: and(
        eq(order.sellerId, org.id),
        orderId ? eq(order.id, orderId) : undefined,
        eq(order.mode, 'pickup'),
        inArray(order.orderStatus, [
          'OrderPaymentDue',
          'OrderProcessing',
          'OrderPickupAvailable',
        ]),
        gte(order.pickupTime, new Date(platformMidnight(now.getTime()))),
        notExists(
          this.db
            .select({ id: refund.id })
            .from(refund)
            .where(
              and(
                eq(refund.orderId, order.id),
                or(
                  inArray(refund.status, ['pending', 'settling']),
                  and(
                    eq(refund.status, 'refunded'),
                    eq(refund.reasonCode, 'storeClosed'),
                  ),
                ),
              ),
            ),
        ),
      ),
      columns: {
        customer: true,
        id: true,
        orderNumber: true,
        orderStatus: true,
        paymentDate: true,
        paymentMethod: true,
        pickupTime: true,
        total: true,
      },
      orderBy: asc(order.pickupTime),
    });

    const closed = closedPickup(org, specialHours);

    for (const pickup of pickups) {
      if (!pickup.pickupTime || !closed(pickup.pickupTime)) continue;

      if (pickup.orderStatus === 'OrderPaymentDue')
        affected.unpaidOrders.push(pickup);
      else if (
        !Number(pickup.total) ||
        getRefundChannel(pickup.paymentMethod) === 'ecpay'
      )
        affected.refundOrders.push(pickup);
      else affected.manualRefundOrders.push(pickup);
    }

    return affected;
  }

  async create(
    organizationId: string,
    dto: CreateSpecialHoursDto,
  ): Promise<SpecialHoursDto> {
    this.assertRange(dto);
    this.assertNotEnded(dto);

    const [created] = await this.rejectOverlap(
      { ...dto, organizationId },
      this.db
        .insert(organizationSpecialHours)
        .values({ ...dto, id: randomUUID(), organizationId })
        .returning(),
    );

    return created;
  }

  async update(
    organizationId: string,
    id: string,
    dto: UpdateSpecialHoursDto,
  ): Promise<SpecialHoursDto> {
    const where = and(
      eq(organizationSpecialHours.organizationId, organizationId),
      eq(organizationSpecialHours.id, id),
    );
    const existing = await this.db.query.organizationSpecialHours.findFirst({
      where,
    });
    if (!existing) throw notFoundError('specialHoursNotFound');

    const next = { ...existing, ...dto };
    this.assertRange(next);
    // 進行中的可以提早結束，刪掉整筆會讓已過的公休日從損益兩平的營業日數消失
    if (!endsEarly(existing, next)) this.assertNotEnded(next);

    const [updated] = await this.rejectOverlap(
      next,
      this.db
        .update(organizationSpecialHours)
        .set({ ...dto, updatedAt: new Date() })
        .where(where)
        .returning(),
    );
    if (!updated) throw notFoundError('specialHoursNotFound');

    return updated;
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(organizationSpecialHours)
      .where(
        and(
          eq(organizationSpecialHours.organizationId, organizationId),
          eq(organizationSpecialHours.id, id),
        ),
      )
      .returning({ id: organizationSpecialHours.id });
    if (!deleted.length) throw notFoundError('specialHoursNotFound');
  }

  private assertRange({ validFrom, validThrough }: SpecialHoursRange): void {
    if (validFrom > validThrough)
      throw badRequestError('specialHoursInvalidRange');

    const yearAfter = new Date(validFrom);
    yearAfter.setUTCFullYear(yearAfter.getUTCFullYear() + 1);
    if (validThrough >= yearAfter.toISOString().slice(0, 10))
      throw badRequestError('specialHoursTooLong');
  }

  private assertNotEnded({ validThrough }: SpecialHoursRange): void {
    if (validThrough < platformDateString(new Date()))
      throw badRequestError('specialHoursEnded');
  }

  private async rejectOverlap<T>(
    range: {
      id?: string;
      organizationId: string;
      validFrom: string;
      validThrough: string;
    },
    write: Promise<T>,
  ): Promise<T> {
    try {
      return await write;
    } catch (error) {
      if (pgErrorCode(error) !== '23P01') throw error;

      const conflict = await this.db.query.organizationSpecialHours.findFirst({
        where: and(
          eq(organizationSpecialHours.organizationId, range.organizationId),
          lte(organizationSpecialHours.validFrom, range.validThrough),
          gte(organizationSpecialHours.validThrough, range.validFrom),
          range.id ? ne(organizationSpecialHours.id, range.id) : undefined,
        ),
      });
      if (!conflict) throw error;

      throw conflictError('specialHoursOverlap', conflict, { conflict });
    }
  }
}
