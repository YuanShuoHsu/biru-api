import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import {
  organizationClosedError,
  organizationComingSoonError,
} from '../common/utils/organization-closure.js';
import { closedBeforeOpening } from '../common/utils/organization-opening.js';
import {
  findSpecialHours,
  findSpecialHoursByOrganization,
  lockOrganization,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { auditLog } from '../db/schema/audit.js';
import {
  diningTable,
  diningTableCombination,
} from '../db/schema/dining-tables.js';
import { organization, type Organization } from '../db/schema/organizations.js';
import {
  RESERVATION_ACTIVE_STATUSES,
  type Reservation,
  reservation,
  reservationTable,
} from '../db/schema/reservations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  RESERVATION_SLIP_VOIDED_EVENT,
  type ReservationSlipVoidedEvent,
} from '../events/reservation-slip-voided.event.js';
import {
  RESERVATION_UPDATED_EVENT,
  type ReservationChange,
  type ReservationUpdatedEvent,
} from '../events/reservation-updated.event.js';
import { OrderQrService } from '../orders/order-qr.service.js';

import type {
  CreateReservationDto,
  MyReservationsResponseDto,
  ReservationAvailabilityQueryDto,
  ReservationAvailabilityResponseDto,
  ReservationDatesResponseDto,
  ReservationResponseDto,
  ReservationTableStatusResponseDto,
  UpdateReservationDto,
} from './dto/reservation.dto.js';
import {
  NO_SHOW_HISTORY_MONTHS,
  noShowPoints,
  noShowScore,
  noShowSuspendedUntil,
} from './no-show-penalty.js';
import { reservationClosure } from './reservation-closure.js';
import {
  badRequestError,
  conflictError,
  forbiddenError,
  notFoundError,
} from './reservation-errors.js';
import {
  BOOKING_HORIZON_DAYS,
  canModifyReservation,
  checkInOpensAt,
  exceededHoldingLimit,
  heldUntil,
  maskName,
  needsReminder,
  REMINDER_LEAD_MINUTES,
  type ReservationSlot,
  reservationSlots,
} from './reservation-rules.js';
import { voidReservationSlips } from './reservation-slips.service.js';
import {
  assignTables,
  maxReservablePartySize,
  occupancyDuring,
} from './table-assignment.js';

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];
type Db = Pick<DrizzleDB, 'query' | 'select'>;

type BookingOrganization = Pick<
  Organization,
  'closedAt' | 'comingSoon' | 'id' | 'openingDate' | 'openingHours'
>;

const PERSONAL_DATA_RETENTION_MS = 30 * DAY_MS;
const LONGEST_MONTH_MS = 31 * DAY_MS;

const responseRelations = {
  organization: { columns: { name: true, openingHours: true, slug: true } },
  tables: { columns: { tableNumber: true } },
} as const;

@Injectable()
export class ReservationsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly orderQrService: OrderQrService,
  ) {}

  private async findOrganization(slug: string): Promise<BookingOrganization> {
    const org = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
      columns: {
        closedAt: true,
        comingSoon: true,
        id: true,
        openingDate: true,
        openingHours: true,
      },
    });
    if (!org) throw organizationNotFoundError();

    return org;
  }

  private emit(
    change: ReservationChange,
    { id, organizationId }: { id: string; organizationId: string },
  ): void {
    this.eventEmitter.emit(RESERVATION_UPDATED_EVENT, {
      change,
      organizationId,
      reservationId: id,
    } satisfies ReservationUpdatedEvent);
  }

  private emitSlipVoided(voided: ReservationSlipVoidedEvent | null): void {
    if (voided) this.eventEmitter.emit(RESERVATION_SLIP_VOIDED_EVENT, voided);
  }

  private async calendarOf(
    db: Db,
    org: BookingOrganization,
    from: Date,
    through: Date,
  ) {
    return openingCalendar(org.openingHours, [
      ...closedBeforeOpening(org),
      ...(await findSpecialHours(db, org.id, from, through)),
    ]);
  }

  private async findTables(db: Db, organizationId: string) {
    const [tables, combinations] = await Promise.all([
      db.query.diningTable.findMany({
        where: eq(diningTable.organizationId, organizationId),
        columns: { maxPartySize: true, minPartySize: true, tableNumber: true },
      }),
      db.query.diningTableCombination.findMany({
        where: eq(diningTableCombination.organizationId, organizationId),
        columns: { tableNumbers: true },
      }),
    ]);

    return {
      combinations: combinations.map(({ tableNumbers }) => tableNumbers),
      tables,
    };
  }

  private findOccupancies(
    db: Db,
    organizationId: string,
    { endAt, startAt }: ReservationSlot,
    exceptReservationId?: string,
  ) {
    return db
      .select({
        endAt: reservationTable.endAt,
        startAt: reservationTable.startAt,
        tableNumber: reservationTable.tableNumber,
      })
      .from(reservationTable)
      .where(
        and(
          eq(reservationTable.organizationId, organizationId),
          inArray(reservationTable.status, [...RESERVATION_ACTIVE_STATUSES]),
          lt(reservationTable.startAt, endAt),
          gt(reservationTable.endAt, startAt),
          exceptReservationId
            ? ne(reservationTable.reservationId, exceptReservationId)
            : undefined,
        ),
      );
  }

  private slotsOn(
    calendar: ReturnType<typeof openingCalendar>,
    serviceDate: string,
    partySize: number,
    now: Date,
  ): ReservationSlot[] {
    const day = Date.parse(serviceDate) / DAY_MS;

    return reservationSlots({
      nextDayOpenings: calendar.openingIntervals(day + 1),
      now,
      openings: calendar.openingIntervals(day),
      partySize,
      serviceDate,
    });
  }

  async findDates(
    organizationSlug: string,
  ): Promise<ReservationDatesResponseDto> {
    const org = await this.findOrganization(organizationSlug);
    const now = new Date();
    const [calendar, { combinations, tables }] = await Promise.all([
      this.calendarOf(
        this.db,
        org,
        now,
        new Date(now.getTime() + BOOKING_HORIZON_DAYS * DAY_MS),
      ),
      this.findTables(this.db, org.id),
    ]);
    const maxPartySize = org.closedAt
      ? 0
      : maxReservablePartySize({ combinations, tables });
    if (!maxPartySize) return { dates: [], maxPartySize };

    const today = platformDayNumber(now.getTime());

    return {
      dates: Array.from(
        { length: BOOKING_HORIZON_DAYS + 1 },
        (_, daysAhead) => today + daysAhead,
      )
        .filter((day) => calendar.isOpenOn(day))
        .map((day) => new Date(day * DAY_MS).toISOString().slice(0, 10)),
      maxPartySize,
    };
  }

  async findAvailability(
    organizationSlug: string,
    { date, partySize, reservationId }: ReservationAvailabilityQueryDto,
  ): Promise<ReservationAvailabilityResponseDto> {
    const org = await this.findOrganization(organizationSlug);
    if (org.closedAt) return { slots: [] };

    const dayStart = new Date(date);
    const slots = this.slotsOn(
      await this.calendarOf(
        this.db,
        org,
        dayStart,
        new Date(dayStart.getTime() + DAY_MS),
      ),
      date,
      partySize,
      new Date(),
    );
    if (!slots.length) return { slots: [] };

    const [{ combinations, tables }, occupancies] = await Promise.all([
      this.findTables(this.db, org.id),
      this.findOccupancies(
        this.db,
        org.id,
        {
          endAt: new Date(
            Math.max(...slots.map(({ endAt }) => endAt.getTime())),
          ),
          startAt: slots[0].startAt,
        },
        reservationId,
      ),
    ]);

    return {
      slots: slots.map((slot) => ({
        available:
          'tableNumbers' in
          assignTables({
            ...occupancyDuring(slot, occupancies, tables),
            combinations,
            partySize,
            tables,
          }),
        startAt: slot.startAt,
      })),
    };
  }

  private async findIncidents(db: Db, userId: string, now: Date) {
    const rows = await db.query.reservation.findMany({
      where: and(
        eq(reservation.userId, userId),
        or(
          eq(reservation.status, 'noShow'),
          and(
            eq(reservation.status, 'cancelled'),
            eq(reservation.cancelReason, 'customer'),
          ),
        ),
        gte(
          reservation.endedAt,
          new Date(now.getTime() - NO_SHOW_HISTORY_MONTHS * LONGEST_MONTH_MS),
        ),
      ),
      columns: {
        cancelledAt: true,
        cancelReason: true,
        endedAt: true,
        id: true,
        startAt: true,
        status: true,
      },
    });

    return rows.flatMap((row) => {
      const points = noShowPoints(row);

      return points && row.endedAt
        ? [{ id: row.id, points, recordedAt: row.endedAt }]
        : [];
    });
  }

  private async findSuspendedUntil(
    db: Db,
    userId: string,
    now: Date,
  ): Promise<Date | null> {
    return noShowSuspendedUntil(await this.findIncidents(db, userId, now), now);
  }

  async findNoShowRecord(userId: string) {
    const now = new Date();
    const incidents = await this.findIncidents(this.db, userId, now);

    return {
      score: noShowScore(incidents, now),
      suspendedUntil: noShowSuspendedUntil(incidents, now),
    };
  }

  /** 這筆訂位記了幾次未到、目前累計與暫停到何時；沒有記點時為 null */
  async findPenalty(userId: string, reservationId: string) {
    const now = new Date();
    const incidents = await this.findIncidents(this.db, userId, now);
    const incident = incidents.find(({ id }) => id === reservationId);

    return incident
      ? {
          points: incident.points,
          score: noShowScore(incidents, now),
          suspendedUntil: noShowSuspendedUntil(incidents, now),
        }
      : null;
  }

  // 門市與會員都鎖住，同一張桌、同一位會員的持有上限才不會被同時送出的訂位越過
  private async lockForBooking(tx: Tx, organizationId: string, userId: string) {
    const locked = await lockOrganization(tx, organizationId);
    await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .for('no key update');

    return locked;
  }

  private async plan(
    tx: Tx,
    org: BookingOrganization,
    userId: string,
    { partySize, startAt }: { partySize: number; startAt: Date },
    now: Date,
    exceptReservationId?: string,
  ) {
    const calendar = await this.calendarOf(
      tx,
      org,
      new Date(startAt.getTime() - DAY_MS),
      new Date(startAt.getTime() + DAY_MS),
    );
    // 跨午夜營業時，凌晨的時段屬於前一天
    const [found] = [startAt, new Date(startAt.getTime() - DAY_MS)].flatMap(
      (date) => {
        const serviceDate = platformDateString(date);
        const slot = this.slotsOn(calendar, serviceDate, partySize, now).find(
          (candidate) => candidate.startAt.getTime() === startAt.getTime(),
        );

        return slot ? [{ serviceDate, slot }] : [];
      },
    );
    if (!found) throw badRequestError('reservationSlotUnavailable');

    const { serviceDate, slot } = found;
    const held = await tx.query.reservation.findMany({
      where: and(
        eq(reservation.userId, userId),
        eq(reservation.status, 'booked'),
        gt(reservation.startAt, now),
        exceptReservationId
          ? ne(reservation.id, exceptReservationId)
          : undefined,
      ),
      columns: { organizationId: true, serviceDate: true },
    });
    const limit = exceededHoldingLimit(held, {
      organizationId: org.id,
      serviceDate,
    });
    if (limit)
      throw conflictError(
        limit === 'sameStoreDay'
          ? 'reservationSameDayExists'
          : 'reservationLimitReached',
      );

    const { combinations, tables } = await this.findTables(tx, org.id);
    const assignment = assignTables({
      ...occupancyDuring(
        slot,
        await this.findOccupancies(tx, org.id, slot, exceptReservationId),
        tables,
      ),
      combinations,
      partySize,
      tables,
    });
    if (!('tableNumbers' in assignment))
      throw conflictError('reservationSlotFull');

    return { ...slot, serviceDate, tableNumbers: assignment.tableNumbers };
  }

  private async occupy(
    tx: Tx,
    {
      endAt,
      id,
      organizationId,
      startAt,
      tableNumbers,
    }: ReservationSlot & {
      id: string;
      organizationId: string;
      tableNumbers: number[];
    },
  ): Promise<void> {
    await tx.insert(reservationTable).values(
      tableNumbers.map((tableNumber) => ({
        endAt,
        id: randomUUID(),
        organizationId,
        reservationId: id,
        startAt,
        status: 'booked' as const,
        tableNumber,
      })),
    );
  }

  async create(
    organizationSlug: string,
    userId: string,
    { name, note, partySize, phoneNumber, startAt }: CreateReservationDto,
    idempotencyKey: string | null,
  ): Promise<ReservationResponseDto> {
    const { id: organizationId } =
      await this.findOrganization(organizationSlug);

    const { created, id } = await this.db.transaction(async (tx) => {
      const org = {
        id: organizationId,
        ...(await this.lockForBooking(tx, organizationId, userId)),
      };

      const replayed =
        idempotencyKey &&
        (await tx.query.reservation.findFirst({
          where: and(
            eq(reservation.userId, userId),
            eq(reservation.idempotencyKey, idempotencyKey),
          ),
          columns: { id: true },
        }));
      if (replayed) return { created: false, id: replayed.id };

      if (org.closedAt) throw organizationClosedError();
      if (org.comingSoon && !org.openingDate)
        throw organizationComingSoonError();

      const now = new Date();
      const suspendedUntil = await this.findSuspendedUntil(tx, userId, now);
      if (suspendedUntil)
        throw forbiddenError('reservationSuspended', { suspendedUntil });

      const { tableNumbers, ...slot } = await this.plan(
        tx,
        org,
        userId,
        { partySize, startAt: new Date(startAt) },
        now,
      );
      const id = randomUUID();
      await tx.insert(reservation).values({
        ...slot,
        id,
        idempotencyKey,
        name,
        note: note || null,
        organizationId: org.id,
        partySize,
        phoneNumber,
        remindedAt: needsReminder(slot.startAt, now) ? null : now,
        userId,
      });
      await this.occupy(tx, {
        ...slot,
        id,
        organizationId: org.id,
        tableNumbers,
      });

      return { created: true, id };
    });

    if (created) this.emit('booked', { id, organizationId });

    return this.findOwn(organizationSlug, userId, id);
  }

  async update(
    organizationSlug: string,
    userId: string,
    id: string,
    { note, startAt, ...changes }: UpdateReservationDto,
  ): Promise<ReservationResponseDto> {
    const { id: organizationId } =
      await this.findOrganization(organizationSlug);

    const { reassigned, slipVoided } = await this.db.transaction(async (tx) => {
      const org = {
        id: organizationId,
        ...(await this.lockForBooking(tx, organizationId, userId)),
      };

      const [existing] = await tx
        .select()
        .from(reservation)
        .where(
          and(
            eq(reservation.id, id),
            eq(reservation.organizationId, organizationId),
            eq(reservation.userId, userId),
          ),
        )
        .for('update');
      if (!existing) throw notFoundError('reservationNotFound');

      const now = new Date();
      if (
        existing.status !== 'booked' ||
        !canModifyReservation(existing.startAt, now)
      )
        throw conflictError('reservationNotModifiable');

      const contact = {
        ...changes,
        ...(note !== undefined && { note: note || null }),
      };
      const next = {
        partySize: changes.partySize ?? existing.partySize,
        startAt: startAt ? new Date(startAt) : existing.startAt,
      };
      const movesDate = next.startAt.getTime() !== existing.startAt.getTime();
      const reassigns = movesDate || next.partySize !== existing.partySize;

      if (!reassigns) {
        const slipVoided =
          changes.name &&
          existing.name &&
          maskName(changes.name) !== maskName(existing.name)
            ? await voidReservationSlips(tx, id)
            : null;
        if (Object.keys(contact).length)
          await tx
            .update(reservation)
            .set(contact)
            .where(eq(reservation.id, id));

        return { reassigned: false, slipVoided };
      }

      const { tableNumbers, ...slot } = await this.plan(
        tx,
        org,
        userId,
        next,
        now,
        id,
      );
      const slipVoided = await voidReservationSlips(tx, id);
      await tx
        .delete(reservationTable)
        .where(eq(reservationTable.reservationId, id));
      await tx
        .update(reservation)
        .set({
          ...contact,
          ...slot,
          ...(movesDate && {
            keptAt: null,
            remindedAt: needsReminder(slot.startAt, now) ? null : now,
          }),
        })
        .where(eq(reservation.id, id));
      await this.occupy(tx, {
        ...slot,
        id,
        organizationId: org.id,
        tableNumbers,
      });

      return { reassigned: true, slipVoided };
    });

    this.emitSlipVoided(slipVoided);
    if (reassigned) this.emit('rescheduled', { id, organizationId });

    return this.findOwn(organizationSlug, userId, id);
  }

  private findRow(id: string, userId: string, organizationSlug: string) {
    return this.db.query.reservation
      .findFirst({
        where: and(eq(reservation.id, id), eq(reservation.userId, userId)),
        with: responseRelations,
      })
      .then((row) => {
        if (row?.organization.slug !== organizationSlug)
          throw notFoundError('reservationNotFound');

        return row;
      });
  }

  private async findStoreClosed(
    rows: (Pick<
      Reservation,
      'endAt' | 'id' | 'organizationId' | 'partySize' | 'startAt'
    > & { organization: { openingHours: string | null } })[],
  ): Promise<Set<string>> {
    if (!rows.length) return new Set();

    const specialHours = await findSpecialHoursByOrganization(
      this.db,
      [...new Set(rows.map(({ organizationId }) => organizationId))],
      new Date(
        Math.min(...rows.map(({ startAt }) => startAt.getTime())) - DAY_MS,
      ),
      new Date(Math.max(...rows.map(({ endAt }) => endAt.getTime())) + DAY_MS),
    );

    return new Set(
      rows
        .filter(({ organization: { openingHours }, organizationId, ...row }) =>
          reservationClosure(
            openingHours,
            specialHours.get(organizationId) ?? [],
          )(row),
        )
        .map(({ id }) => id),
    );
  }

  private toResponse(
    row: Awaited<ReturnType<ReservationsService['findRow']>>,
    now: Date,
    storeClosed: boolean,
  ): ReservationResponseDto {
    const booked = row.status === 'booked';
    const { name, slug } = row.organization;

    return {
      canCancel: booked && now < heldUntil(row.startAt),
      canModify: booked && canModifyReservation(row.startAt, now),
      cancelPenalty: booked
        ? noShowPoints({
            cancelledAt: now,
            cancelReason: storeClosed ? 'storeClosed' : 'customer',
            startAt: row.startAt,
            status: 'cancelled',
          })
        : 0,
      cancelReason: row.cancelReason,
      checkInOpensAt: checkInOpensAt(row.startAt),
      endAt: row.endAt,
      heldUntil: heldUntil(row.startAt),
      id: row.id,
      keptAt: row.keptAt,
      name: row.name,
      note: row.note,
      organization: { name, slug },
      partySize: row.partySize,
      phoneNumber: row.phoneNumber,
      seatedAt: row.seatedAt,
      serviceDate: row.serviceDate,
      startAt: row.startAt,
      status: row.status,
      tableNumbers: row.tables
        .map(({ tableNumber }) => tableNumber)
        .toSorted((a, b) => a - b),
    };
  }

  async findOwn(
    organizationSlug: string,
    userId: string,
    id: string,
  ): Promise<ReservationResponseDto> {
    const row = await this.findRow(id, userId, organizationSlug);
    const closed = await this.findStoreClosed(
      row.status === 'booked' ? [row] : [],
    );

    return this.toResponse(row, new Date(), closed.has(id));
  }

  async findMine(userId: string): Promise<MyReservationsResponseDto> {
    const now = new Date();
    const [upcoming, suspendedUntil] = await Promise.all([
      this.db.query.reservation.findMany({
        where: and(
          eq(reservation.userId, userId),
          inArray(reservation.status, [...RESERVATION_ACTIVE_STATUSES]),
          isNull(reservation.endedAt),
          gt(reservation.endAt, now),
        ),
        with: responseRelations,
        orderBy: asc(reservation.startAt),
      }),
      this.findSuspendedUntil(this.db, userId, now),
    ]);
    const closed = await this.findStoreClosed(
      upcoming.filter(({ status }) => status === 'booked'),
    );

    return {
      suspendedUntil,
      upcoming: upcoming.map((row) =>
        this.toResponse(row, now, closed.has(row.id)),
      ),
    };
  }

  private async transition(
    organizationSlug: string,
    userId: string,
    id: string,
    change: 'cancelled' | 'kept',
  ): Promise<ReservationResponseDto> {
    const row = await this.findRow(id, userId, organizationSlug);
    const { organizationId, startAt } = row;
    const now = new Date();
    // 過了保留時間由店員確認後標記未到，客人不能改用取消少記點
    if (now >= heldUntil(startAt))
      throw conflictError('reservationTransitionInvalid');
    const closed = await this.findStoreClosed(
      change === 'cancelled' ? [row] : [],
    );

    const slipVoided = await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(reservation)
        .set(
          change === 'kept'
            ? { keptAt: now }
            : {
                cancelledAt: now,
                cancelReason: closed.has(id) ? 'storeClosed' : 'customer',
                endedAt: now,
                status: 'cancelled',
              },
        )
        .where(and(eq(reservation.id, id), eq(reservation.status, 'booked')))
        .returning({ id: reservation.id });
      if (!updated) throw conflictError('reservationTransitionInvalid');

      return change === 'cancelled' ? voidReservationSlips(tx, id) : null;
    });

    this.emitSlipVoided(slipVoided);
    this.emit(change, { id, organizationId });

    return this.findOwn(organizationSlug, userId, id);
  }

  keep(organizationSlug: string, userId: string, id: string) {
    return this.transition(organizationSlug, userId, id, 'kept');
  }

  cancel(organizationSlug: string, userId: string, id: string) {
    return this.transition(organizationSlug, userId, id, 'cancelled');
  }

  private async findBookedAtTable(
    organizationSlug: string,
    orderQrSessionValue: string | undefined,
    now: Date,
  ) {
    const { mode, tableNumber } = await this.orderQrService.findSession(
      organizationSlug,
      orderQrSessionValue,
    );
    if (mode !== 'dineIn' || !tableNumber) return { later: [] };

    const { id: organizationId } =
      await this.findOrganization(organizationSlug);
    const booked = await this.db
      .select({
        id: reservation.id,
        name: reservation.name,
        organizationId: reservation.organizationId,
        partySize: reservation.partySize,
        serviceDate: reservation.serviceDate,
        startAt: reservation.startAt,
      })
      .from(reservationTable)
      .innerJoin(
        reservation,
        eq(reservation.id, reservationTable.reservationId),
      )
      .where(
        and(
          eq(reservationTable.organizationId, organizationId),
          eq(reservationTable.tableNumber, tableNumber),
          eq(reservationTable.status, 'booked'),
          gt(reservationTable.endAt, now),
          lt(reservationTable.startAt, new Date(now.getTime() + DAY_MS)),
        ),
      )
      .orderBy(asc(reservationTable.startAt));

    return {
      // 逾時但店員還沒標記未到的仍可報到；下一組也到了報到時間時，以下一組為準
      checkIn: booked.findLast(({ startAt }) => checkInOpensAt(startAt) <= now),
      later: booked.filter(({ startAt }) => checkInOpensAt(startAt) > now),
    };
  }

  async findTableStatus(
    organizationSlug: string,
    orderQrSessionValue: string | undefined,
  ): Promise<ReservationTableStatusResponseDto> {
    const now = new Date();
    const { checkIn, later } = await this.findBookedAtTable(
      organizationSlug,
      orderQrSessionValue,
      now,
    );
    const today = platformDateString(now);

    return {
      checkIn: checkIn
        ? {
            maskedName: checkIn.name && maskName(checkIn.name),
            partySize: checkIn.partySize,
            startAt: checkIn.startAt,
          }
        : null,
      nextStartAt:
        later.find(({ serviceDate }) => serviceDate <= today)?.startAt ?? null,
    };
  }

  async checkIn(
    organizationSlug: string,
    orderQrSessionValue: string | undefined,
  ): Promise<void> {
    const now = new Date();
    const { checkIn } = await this.findBookedAtTable(
      organizationSlug,
      orderQrSessionValue,
      now,
    );
    const [seated] = checkIn
      ? await this.db
          .update(reservation)
          .set({ seatedAt: now, status: 'seated' })
          .where(
            and(
              eq(reservation.id, checkIn.id),
              eq(reservation.status, 'booked'),
            ),
          )
          .returning({ id: reservation.id })
      : [];
    if (!checkIn || !seated)
      throw conflictError('reservationCheckInUnavailable');

    this.emit('seated', checkIn);
  }

  /** 到了提醒時間、還沒提醒過的訂位標記為已提醒；特殊營業日受影響的不提醒，由門市處理 */
  async claimDueReminders(): Promise<string[]> {
    const now = new Date();
    const due = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.status, 'booked'),
        isNull(reservation.remindedAt),
        gt(reservation.startAt, now),
        lte(
          reservation.startAt,
          new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60_000),
        ),
      ),
      columns: {
        endAt: true,
        id: true,
        organizationId: true,
        partySize: true,
        startAt: true,
      },
      with: { organization: { columns: { openingHours: true } } },
    });
    if (!due.length) return [];

    const closed = await this.findStoreClosed(due);
    const ids = due.map(({ id }) => id).filter((id) => !closed.has(id));
    if (!ids.length) return [];

    const claimed = await this.db
      .update(reservation)
      .set({ remindedAt: now })
      .where(
        and(
          inArray(reservation.id, ids),
          eq(reservation.status, 'booked'),
          isNull(reservation.remindedAt),
        ),
      )
      .returning({ id: reservation.id });

    return claimed.map(({ id }) => id);
  }

  async erasePersonalData(): Promise<number> {
    const cutoff = new Date(Date.now() - PERSONAL_DATA_RETENTION_MS);

    return this.db.transaction(async (tx) => {
      const erased = await tx
        .update(reservation)
        .set({ name: null, note: null, phoneNumber: null })
        .where(
          and(
            lt(
              sql`COALESCE(${reservation.endedAt}, ${reservation.endAt})`,
              cutoff.toISOString(),
            ),
            or(
              isNotNull(reservation.name),
              isNotNull(reservation.phoneNumber),
              isNotNull(reservation.note),
            ),
          ),
        )
        .returning({ id: reservation.id });
      if (!erased.length) return 0;

      await tx
        .update(auditLog)
        .set({
          changes: sql`${auditLog.changes} - 'name' - 'note' - 'phoneNumber'`,
        })
        .where(
          and(
            eq(auditLog.resource, 'reservation'),
            inArray(
              auditLog.resourceId,
              erased.map(({ id }) => id),
            ),
          ),
        );

      return erased.length;
    });
  }
}
