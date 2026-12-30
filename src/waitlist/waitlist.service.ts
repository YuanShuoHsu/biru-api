import { createHash, randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  or,
  sql,
  type Column,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import {
  ADMIN_BOARD_COLUMN_LIMIT,
  ADMIN_BOARD_DONE_COLUMN_LIMIT,
} from '../common/constants/board.js';
import { PERSONAL_DATA_RETENTION_MS } from '../common/constants/personal-data.js';
import {
  DAY_MS,
  PLATFORM_TIMEZONE,
  platformDateString,
  platformMidnight,
} from '../common/constants/timezone.js';
import {
  buildFilterCondition,
  buildPhoneFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  openingCalendar,
  specialHoursOn,
} from '../common/utils/opening-hours.js';
import { assertOrganizationServing } from '../common/utils/organization-closure.js';
import { closedBeforeOpening } from '../common/utils/organization-opening.js';
import {
  findSpecialHours,
  findSpecialHoursByOrganization,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { isUniqueViolation } from '../common/utils/pg-errors.js';
import type { CancelReason, Language } from '../db/schema/enums.js';
import { organization, type Organization } from '../db/schema/organizations.js';
import { reservation } from '../db/schema/reservations.js';
import { auditLog } from '../db/schema/audit.js';
import { user } from '../db/schema/users.js';
import {
  WAITLIST_ACTIVE_STATUSES,
  WAITLIST_ENDED_STATUSES,
  waitlistTicket,
  waitlistTicketStatusEnum,
  type WaitlistTicket,
  type WaitlistTicketStatus,
} from '../db/schema/waitlist.js';
import { findTableNumbers } from '../dining-tables/table-numbers.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  WAITLIST_UPDATED_EVENT,
  type WaitlistUpdatedEvent,
} from '../events/waitlist-updated.event.js';
import { maskName } from '../leaderboards/leaderboard-identity.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import type { PublicSpecialHoursDto } from '../organizations/dto/special-hours.dto.js';
import { LATE_HOLD_MINUTES } from '../reservations/reservation-rules.js';
import { assertTabletFor } from '../tablets/assert-tablet-for.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type {
  CreateWaitlistTicketDto,
  StaffWaitlistTicketDto,
} from './dto/create-waitlist-ticket.dto.js';
import type {
  AdminWaitlistResponseDto,
  AdminWaitlistTicketDto,
  WaitlistStatusResponseDto,
  WaitlistTicketDetailResponseDto,
  WaitlistTicketListItemDto,
  WaitlistTicketResponseDto,
} from './dto/waitlist-response.dto.js';
import type {
  NoShowWaitlistTicketDto,
  RejoinWaitlistResponseDto,
} from './dto/rejoin-waitlist.dto.js';
import type {
  CalledWaitlistTicketDto,
  SeatWaitlistTicketsResponseDto,
} from './dto/seat-waitlist-tickets.dto.js';
import {
  WAITLIST_TICKET_DATE_FILTER_FIELDS,
  WAITLIST_TICKET_ENUM_FILTER_FIELDS,
  WAITLIST_TICKET_NUMBER_FILTER_FIELDS,
  WAITLIST_TICKET_STRING_FILTER_FIELDS,
  type WaitlistTicketPaginationQueryDto,
} from './dto/waitlist-ticket-pagination-query.dto.js';
import type { WaitlistStatsResponseDto } from './dto/waitlist-stats.dto.js';
import type { WaitlistSettingsResponseDto } from './dto/waitlist-settings.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
  type WaitlistAudience,
} from './waitlist-errors.js';
import {
  isValidWaitlistQrToken,
  issueWaitlistQrSession,
  verifyWaitlistQrSession,
  waitlistQrToken,
} from './waitlist-qr-token.js';
import {
  canTransition,
  estimateWaitMinutes,
  findGroup,
  formatTicketNumber,
  getAvailableTransitions,
  getAvailability,
  getHoldUntil,
  getRejoinUntil,
  isOverdue,
  isRevert,
  NEAR_TURN_AHEAD_COUNT,
  REJOIN_AHEAD_COUNT,
  type StaffTransitionStatus,
  staleTicketCutoff,
  WAITLIST_CUTOFF_MINUTES,
  WAITLIST_GROUPS,
} from './waitlist-rules.js';

const PHONE_SUFFIX_LENGTH = 3;
const PUBLIC_CALLED_TICKET_LIMIT = 5;

const toTabletTicket = ({
  createdAt,
  id,
  number,
  partySize,
  phoneNumber,
  prefix,
}: WaitlistTicket): NoShowWaitlistTicketDto => ({
  createdAt,
  id,
  partySize,
  phoneSuffix: phoneNumber?.slice(-PHONE_SUFFIX_LENGTH) ?? '',
  ticketNumber: formatTicketNumber(prefix, number),
});

const calledAtsOf = (tickets: Pick<WaitlistTicket, 'calledAt'>[]) =>
  tickets.flatMap(({ calledAt }) => (calledAt ? [calledAt] : []));

const inTodayQueue = (organizationId: string, now = new Date()) =>
  and(
    eq(waitlistTicket.organizationId, organizationId),
    or(
      inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
      gte(waitlistTicket.serviceDate, platformDateString(now)),
      gte(waitlistTicket.endedAt, new Date(platformMidnight(now.getTime()))),
    ),
  );

interface QueuePosition {
  createdAt: Date | SQLWrapper;
  queuedAfter: Date | SQLWrapper | null;
  rejoinedAt: Date | SQLWrapper | null;
}

const queueOrder = ({ createdAt, queuedAfter, rejoinedAt }: QueuePosition) => {
  const toSql = (at: Date | SQLWrapper | null) =>
    at instanceof Date ? utcTimestampParam(at) : at;

  return sql`(COALESCE(${toSql(queuedAfter)}, ${toSql(createdAt)}), COALESCE(${toSql(rejoinedAt)}, ${toSql(createdAt)}))`;
};

export const waitingAheadOf = ({
  organizationId,
  prefix,
  ...position
}: QueuePosition & {
  organizationId: string | SQLWrapper;
  prefix: string | SQLWrapper;
}) =>
  and(
    eq(waitlistTicket.organizationId, organizationId),
    eq(waitlistTicket.prefix, prefix),
    eq(waitlistTicket.status, 'waiting'),
    sql`${queueOrder(waitlistTicket)} < ${queueOrder(position)}`,
  );

const endedOnTodayBoard = (
  { endedAt, serviceDate }: Pick<WaitlistTicket, 'endedAt' | 'serviceDate'>,
  now: Date,
) =>
  serviceDate >= platformDateString(now) ||
  (!!endedAt && endedAt.getTime() >= platformMidnight(now.getTime()));

const keptBeforeCall = ({
  calledAt,
  confirmedAt,
  status,
}: Pick<WaitlistTicket, 'calledAt' | 'confirmedAt' | 'status'>) =>
  status === 'called' && !!calledAt && !!confirmedAt && confirmedAt < calledAt;

const isActive = (status: WaitlistTicketStatus) =>
  (WAITLIST_ACTIVE_STATUSES as readonly WaitlistTicketStatus[]).includes(
    status,
  );

const WAITLIST_TICKET_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  name: 'last',
  phoneNumber: 'last',
  email: 'last',
  calledAt: 'last',
  confirmedAt: 'last',
  endedAt: 'last',
};

@Injectable()
export class WaitlistService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly orderQrService: OrderQrService,
  ) {}

  private async getOrgBySlug(slug: string) {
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

  private async verifyQrSession(organizationSlug: string, value: unknown) {
    const org = await this.getOrgBySlug(organizationSlug);
    const secret = await this.orderQrService.secretOf(org.id);
    return {
      org,
      secret,
      session: verifyWaitlistQrSession(org.id, secret, value),
    };
  }

  async scanQr(organizationSlug: string, token: string | undefined) {
    const org = await this.orderQrService.findBySlugOrHistory(organizationSlug);
    if (!org) return null;

    return {
      issued:
        token && isValidWaitlistQrToken(org.id, org.secret, token)
          ? issueWaitlistQrSession(org.id, org.secret)
          : null,
      slug: org.slug,
    };
  }

  async findQrSession(organizationSlug: string, value: unknown) {
    const { session } = await this.verifyQrSession(organizationSlug, value);
    if (!session) throw notFoundError('waitlistQrSessionNotFound', 'guest');
    return { expiresAt: session.expiresAt };
  }

  async renewQrSession(organizationSlug: string, value: unknown) {
    const { org, secret, session } = await this.verifyQrSession(
      organizationSlug,
      value,
    );
    return session
      ? issueWaitlistQrSession(org.id, secret, session.scannedAt)
      : null;
  }

  async getQrToken(organizationSlug: string) {
    const org = await this.getOrgBySlug(organizationSlug);
    return {
      token: waitlistQrToken(
        org.id,
        await this.orderQrService.secretOf(org.id),
      ),
    };
  }

  private async settingsOf(
    organizationId: string,
  ): Promise<WaitlistSettingsResponseDto> {
    const tableNumbers = await findTableNumbers(this.db, organizationId);

    return {
      cutoffMinutes: WAITLIST_CUTOFF_MINUTES,
      enabled: tableNumbers.length > 0,
      groups: WAITLIST_GROUPS,
    };
  }

  private async findTicket(
    organizationSlug: string,
    ticketId: string,
    audience: WaitlistAudience,
  ) {
    const org = await this.getOrgBySlug(organizationSlug);
    const ticket = await this.db.query.waitlistTicket.findFirst({
      where: and(
        eq(waitlistTicket.id, ticketId),
        eq(waitlistTicket.organizationId, org.id),
      ),
    });
    if (!ticket) throw notFoundError('waitlistTicketNotFound', audience);
    return ticket;
  }

  async findActiveTicket(organizationSlug: string, ticketId: string) {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'guest');
    if (!isActive(ticket.status))
      throw badRequestError('waitlistTransitionInvalid', 'guest');
    return ticket;
  }

  private async countAhead(ticket: WaitlistTicket): Promise<number> {
    if (ticket.status !== 'waiting') return 0;

    const [{ value }] = await this.db
      .select({ value: count() })
      .from(waitlistTicket)
      .where(waitingAheadOf(ticket));

    return value;
  }

  private async askedAtOnJoin(
    tx: Pick<DrizzleDB, 'select'>,
    organizationId: string,
    prefix: string,
    joinedAt: Date,
  ): Promise<Date | null> {
    const [{ value }] = await tx
      .select({ value: count() })
      .from(waitlistTicket)
      .where(
        waitingAheadOf({
          createdAt: joinedAt,
          organizationId,
          prefix,
          queuedAfter: null,
          rejoinedAt: null,
        }),
      );

    return value <= NEAR_TURN_AHEAD_COUNT ? joinedAt : null;
  }

  private toTicketResponse(
    ticket: WaitlistTicket,
    aheadCount: number,
  ): WaitlistTicketResponseDto {
    return {
      aheadCount,
      calledAt: ticket.calledAt,
      confirmedAt: ticket.confirmedAt,
      createdAt: ticket.createdAt,
      endedAt: ticket.endedAt,
      holdUntil: getHoldUntil(ticket),
      id: ticket.id,
      partySize: ticket.partySize,
      prefix: ticket.prefix,
      status: ticket.status,
      ticketNumber: formatTicketNumber(ticket.prefix, ticket.number),
    };
  }

  private async noticeLangs(
    tickets: { email: string | null; locale: Language }[],
  ) {
    const emails = [
      ...new Set(
        tickets.flatMap(({ email }) => (email ? [email.toLowerCase()] : [])),
      ),
    ];
    const members = emails.length
      ? await this.db
          .select({ email: user.email, lang: user.lang })
          .from(user)
          .where(and(inArray(user.email, emails), eq(user.emailVerified, true)))
      : [];
    const memberLangs = new Map(
      members.map(({ email, lang }) => [email, lang]),
    );

    return ({ email, locale }: { email: string | null; locale: Language }) =>
      (email && memberLangs.get(email.toLowerCase())) || locale;
  }

  private specialHoursAround(organizationId: string, now: Date) {
    return findSpecialHours(
      this.db,
      organizationId,
      new Date(now.getTime() - DAY_MS),
      new Date(now.getTime() + DAY_MS),
    );
  }

  private availabilityAt(
    org: Pick<Organization, 'comingSoon' | 'openingDate' | 'openingHours'>,
    specialHours: PublicSpecialHoursDto[],
    now: Date,
  ) {
    return {
      ...getAvailability(
        openingCalendar(org.openingHours, [
          ...closedBeforeOpening(org),
          ...specialHours,
        ]),
        WAITLIST_CUTOFF_MINUTES,
        now,
      ),
      specialHours: specialHoursOn(specialHours, platformDateString(now)),
    };
  }

  private emitUpdated(
    organizationId: string,
    ticket: WaitlistUpdatedEvent['ticket'],
  ) {
    this.eventEmitter.emit(WAITLIST_UPDATED_EVENT, {
      organizationId,
      ticket,
    } satisfies WaitlistUpdatedEvent);
  }

  async getPublicStatusByOrganizationId(
    organizationId: string,
  ): Promise<WaitlistStatusResponseDto> {
    const now = new Date();
    const [org, tickets, specialHours, settings] = await Promise.all([
      this.db.query.organization.findFirst({
        where: eq(organization.id, organizationId),
        columns: { comingSoon: true, openingDate: true, openingHours: true },
      }),
      this.db
        .select({
          calledAt: waitlistTicket.calledAt,
          confirmedAt: waitlistTicket.confirmedAt,
          number: waitlistTicket.number,
          prefix: waitlistTicket.prefix,
          status: waitlistTicket.status,
        })
        .from(waitlistTicket)
        .where(inTodayQueue(organizationId))
        .orderBy(desc(waitlistTicket.calledAt)),
      this.specialHoursAround(organizationId, now),
      this.settingsOf(organizationId),
    ]);
    if (!org) throw organizationNotFoundError();

    return {
      ...this.availabilityAt(org, specialHours, now),
      enabled: settings.enabled,
      groups: settings.groups.map((group) => {
        const groupTickets = tickets.filter(
          ({ prefix }) => prefix === group.prefix,
        );
        const current = groupTickets.find(({ calledAt }) => calledAt);
        const waitingCount = groupTickets.filter(
          ({ status }) => status === 'waiting',
        ).length;

        return {
          ...group,
          calledTicketNumbers: groupTickets
            .filter(
              (ticket) => ticket.status === 'called' && !isOverdue(ticket, now),
            )
            .slice(0, PUBLIC_CALLED_TICKET_LIMIT)
            .map((ticket) => formatTicketNumber(ticket.prefix, ticket.number)),
          currentTicketNumber: current
            ? formatTicketNumber(current.prefix, current.number)
            : null,
          estimatedWaitMinutes: estimateWaitMinutes(
            calledAtsOf(groupTickets),
            waitingCount,
            now,
          ),
          waitingCount,
        };
      }),
    };
  }

  async getPublicStatus(
    organizationSlug: string,
  ): Promise<WaitlistStatusResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    return this.getPublicStatusByOrganizationId(org.id);
  }

  async createTicket(
    organizationSlug: string,
    dto: CreateWaitlistTicketDto,
    userId: string | null,
    locale: Language,
    idempotencyKey: string | null,
    qrSessionValue?: unknown,
    tablet: PairedTablet | null = null,
  ): Promise<WaitlistTicketResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    if (tablet) assertTabletFor(tablet, org.id);

    const idempotencyFingerprint = idempotencyKey
      ? createHash('sha256').update(JSON.stringify(dto)).digest('hex')
      : null;
    const findReplay = async (db: Pick<DrizzleDB, 'query'>) => {
      if (!idempotencyKey) return undefined;
      const existing = await db.query.waitlistTicket.findFirst({
        where: and(
          eq(waitlistTicket.organizationId, org.id),
          eq(waitlistTicket.idempotencyKey, idempotencyKey),
        ),
      });
      if (
        existing?.idempotencyFingerprint &&
        existing.idempotencyFingerprint !== idempotencyFingerprint
      )
        throw conflictError('waitlistIdempotencyConflict', 'guest', {
          ticketId: existing.id,
        });
      return existing;
    };

    const settings = await this.settingsOf(org.id);

    const replayed = await findReplay(this.db);
    if (replayed)
      return this.toTicketResponse(replayed, await this.countAhead(replayed));

    assertOrganizationServing(org);
    if (!settings.enabled) throw badRequestError('waitlistDisabled', 'guest');
    const now = new Date();
    const { cutoff, open } = this.availabilityAt(
      org,
      await this.specialHoursAround(org.id, now),
      now,
    );
    if (!open) throw badRequestError('waitlistClosed', 'guest');
    if (cutoff) throw badRequestError('waitlistCutoff', 'guest');
    if (
      !tablet &&
      !verifyWaitlistQrSession(
        org.id,
        await this.orderQrService.secretOf(org.id),
        qrSessionValue,
      )
    )
      throw badRequestError('waitlistQrRequired', 'guest');

    const group = findGroup(settings.groups, dto.partySize);
    if (!group) throw badRequestError('waitlistPartySizeUnavailable', 'guest');

    if (userId && (await this.hasReservationToday(org.id, userId, now)))
      throw conflictError('waitlistReservedToday', 'guest');

    const { created, ticket } = await this.db.transaction(async (tx) => {
      await tx
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, org.id))
        .for('update');
      const now = new Date();

      const duplicate = await findReplay(tx);
      if (duplicate) return { created: false, ticket: duplicate };

      const inQueue = await tx.query.waitlistTicket.findFirst({
        where: and(
          eq(waitlistTicket.organizationId, org.id),
          eq(waitlistTicket.phoneNumber, dto.phoneNumber),
          inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
        ),
        columns: { id: true },
      });
      if (inQueue) throw conflictError('waitlistPhoneInQueue', 'guest');

      // 號碼要接在看板上所有號碼之後，只算今天的話跨午夜會出現兩張同號
      const [{ value: lastNumber }] = await tx
        .select({ value: max(waitlistTicket.number) })
        .from(waitlistTicket)
        .where(
          and(
            inTodayQueue(org.id, now),
            eq(waitlistTicket.prefix, group.prefix),
          ),
        );

      const [inserted] = await tx
        .insert(waitlistTicket)
        .values({
          id: randomUUID(),
          organizationId: org.id,
          serviceDate: platformDateString(now),
          prefix: group.prefix,
          number: (lastNumber || 0) + 1,
          partySize: dto.partySize,
          name: dto.name.trim(),
          phoneNumber: dto.phoneNumber,
          email: dto.email || null,
          locale,
          idempotencyKey,
          idempotencyFingerprint,
          userId,
          askedAt: await this.askedAtOnJoin(tx, org.id, group.prefix, now),
          createdAt: now,
        })
        .returning();

      return { created: true, ticket: inserted };
    });

    if (created)
      this.emitUpdated(org.id, { id: ticket.id, status: ticket.status });

    return this.toTicketResponse(ticket, await this.countAhead(ticket));
  }

  // 前一個營業日跨過午夜的訂位，日期仍是前一天；超過遲到保留時間的可以改用候位
  private async hasReservationToday(
    organizationId: string,
    userId: string,
    now: Date,
  ): Promise<boolean> {
    const reserved = await this.db.query.reservation.findFirst({
      where: and(
        eq(reservation.organizationId, organizationId),
        eq(reservation.userId, userId),
        eq(reservation.status, 'booked'),
        inArray(reservation.serviceDate, [
          platformDateString(now),
          platformDateString(new Date(now.getTime() - DAY_MS)),
        ]),
        gt(
          reservation.startAt,
          new Date(now.getTime() - LATE_HOLD_MINUTES * 60_000),
        ),
      ),
      columns: { id: true },
    });

    return !!reserved;
  }

  private calledTicketsToday(organizationId: string, prefix: string) {
    return this.db
      .select({
        calledAt: waitlistTicket.calledAt,
        number: waitlistTicket.number,
      })
      .from(waitlistTicket)
      .where(
        and(
          inTodayQueue(organizationId),
          eq(waitlistTicket.prefix, prefix),
          isNotNull(waitlistTicket.calledAt),
        ),
      )
      .orderBy(desc(waitlistTicket.calledAt));
  }

  async getTicket(
    organizationSlug: string,
    ticketId: string,
  ): Promise<WaitlistTicketDetailResponseDto> {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'guest');
    const [aheadCount, calledTickets] = await Promise.all([
      this.countAhead(ticket),
      this.calledTicketsToday(ticket.organizationId, ticket.prefix),
    ]);
    const now = new Date();

    return {
      ...this.toTicketResponse(ticket, aheadCount),
      currentTicketNumber: calledTickets.length
        ? formatTicketNumber(ticket.prefix, calledTickets[0].number)
        : null,
      estimatedWaitMinutes:
        ticket.status === 'waiting'
          ? estimateWaitMinutes(calledAtsOf(calledTickets), aheadCount, now)
          : null,
      rejoinUntil: getRejoinUntil(ticket, now),
    };
  }

  private async lockForReturnToQueue(
    tx: Pick<DrizzleDB, 'query' | 'select'>,
    ticket: WaitlistTicket,
    audience: WaitlistAudience,
  ) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, ticket.organizationId))
      .for('update');

    if (!endedOnTodayBoard(ticket, new Date()))
      throw conflictError('waitlistTicketOffBoard', audience);

    const group = findGroup(WAITLIST_GROUPS, ticket.partySize);
    if (group?.prefix !== ticket.prefix)
      throw conflictError('waitlistGroupChanged', audience);

    const inQueue =
      ticket.phoneNumber &&
      (await tx.query.waitlistTicket.findFirst({
        where: and(
          eq(waitlistTicket.organizationId, ticket.organizationId),
          eq(waitlistTicket.phoneNumber, ticket.phoneNumber),
          inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
          ne(waitlistTicket.id, ticket.id),
        ),
        columns: { id: true },
      }));
    if (inQueue) throw conflictError('waitlistPhoneInQueue', audience);
  }

  private async updateStatus(
    ticket: WaitlistTicket,
    status: WaitlistTicketStatus,
    audience: WaitlistAudience,
    cancelReason?: CancelReason,
  ): Promise<WaitlistTicket> {
    if (!canTransition(ticket.status, status))
      throw badRequestError('waitlistTransitionInvalid', audience);

    const now = new Date();
    const revert = isRevert(ticket.status, status);
    const [updated] = await this.db.transaction(async (tx) => {
      if (!isActive(ticket.status) && isActive(status))
        await this.lockForReturnToQueue(tx, ticket, audience);

      return tx
        .update(waitlistTicket)
        .set(
          status === 'waiting'
            ? {
                calledAt: null,
                cancelReason: null,
                ...(!keptBeforeCall(ticket) && { confirmedAt: null }),
                endedAt: null,
                status,
              }
            : revert
              ? {
                  calledAt: now,
                  ...(ticket.status === 'noShow' && { confirmedAt: null }),
                  endedAt: null,
                  status,
                }
              : status === 'called'
                ? {
                    calledAt: now,
                    ...(ticket.status === 'called' && { confirmedAt: null }),
                    status,
                  }
                : { cancelReason, endedAt: now, status },
        )
        .where(
          and(
            eq(waitlistTicket.id, ticket.id),
            eq(waitlistTicket.status, ticket.status),
          ),
        )
        .returning()
        .catch((error: unknown) => {
          if (isUniqueViolation(error))
            throw conflictError('waitlistPhoneInQueue', audience);
          throw error;
        });
    });
    if (!updated) throw badRequestError('waitlistTransitionInvalid', audience);

    // 退回不帶號碼牌狀態，避免通知服務把它當成新取號、新叫號而重寄信
    this.emitUpdated(
      updated.organizationId,
      revert ? null : { id: updated.id, status: updated.status },
    );

    return updated;
  }

  async cancelTicket(
    organizationSlug: string,
    ticketId: string,
  ): Promise<WaitlistTicketResponseDto> {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'guest');
    if (!isActive(ticket.status))
      throw badRequestError('waitlistTransitionInvalid', 'guest');

    return this.toTicketResponse(
      await this.updateStatus(ticket, 'cancelled', 'guest'),
      0,
    );
  }

  async cancelForStoreClosed(
    organizationSlug: string,
    ticketId: string,
  ): Promise<WaitlistTicket> {
    return this.updateStatus(
      await this.findTicket(organizationSlug, ticketId, 'staff'),
      'cancelled',
      'staff',
      'storeClosed',
    );
  }

  async confirmTicket(
    organizationSlug: string,
    ticketId: string,
  ): Promise<WaitlistTicketResponseDto> {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'guest');
    if (ticket.status !== 'waiting' && ticket.status !== 'called')
      throw badRequestError('waitlistTransitionInvalid', 'guest');
    if (ticket.confirmedAt)
      return this.toTicketResponse(ticket, await this.countAhead(ticket));

    const [updated] = await this.db
      .update(waitlistTicket)
      .set({ confirmedAt: new Date() })
      .where(
        and(
          eq(waitlistTicket.id, ticket.id),
          eq(waitlistTicket.status, ticket.status),
          ticket.calledAt
            ? eq(waitlistTicket.calledAt, ticket.calledAt)
            : undefined,
        ),
      )
      .returning();
    if (!updated) throw badRequestError('waitlistTransitionInvalid', 'guest');

    this.emitUpdated(updated.organizationId, null);

    return this.toTicketResponse(updated, await this.countAhead(updated));
  }

  private heldBy(
    organizationId: string,
    ticketIds: string[],
    userId: string | null,
  ) {
    return and(
      eq(waitlistTicket.organizationId, organizationId),
      or(
        ticketIds.length ? inArray(waitlistTicket.id, ticketIds) : undefined,
        userId ? eq(waitlistTicket.userId, userId) : undefined,
      ),
    );
  }

  private findLatestTicket(where: SQL | undefined) {
    return this.db.query.waitlistTicket.findFirst({
      where,
      orderBy: sql`${waitlistTicket.endedAt} desc nulls first`,
    });
  }

  async listNoShowTickets(
    organizationSlug: string,
    tablet: PairedTablet,
  ): Promise<NoShowWaitlistTicketDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    assertTabletFor(tablet, org.id);

    const now = new Date();
    const tickets = await this.db
      .select()
      .from(waitlistTicket)
      .where(
        and(inTodayQueue(org.id, now), eq(waitlistTicket.status, 'noShow')),
      )
      .orderBy(desc(waitlistTicket.endedAt));

    return tickets
      .filter((ticket) => getRejoinUntil(ticket, now))
      .map(toTabletTicket);
  }

  async listCalledTickets(
    organizationSlug: string,
    tablet: PairedTablet,
  ): Promise<CalledWaitlistTicketDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    assertTabletFor(tablet, org.id, 'order');

    const rows = await this.db
      .select({
        // Drizzle 以第一欄是否為 null 判斷有沒有 join 到，要放不為 null 的欄位
        member: { name: user.name, image: user.image },
        ticket: waitlistTicket,
      })
      .from(waitlistTicket)
      .leftJoin(user, eq(user.id, waitlistTicket.userId))
      .where(and(inTodayQueue(org.id), eq(waitlistTicket.status, 'called')))
      .orderBy(desc(waitlistTicket.calledAt));

    return rows.map(({ member, ticket }) => ({
      ...toTabletTicket(ticket),
      member: member && { image: member.image, name: maskName(member.name) },
    }));
  }

  async rejoinQueue(
    organizationSlug: string,
    ticketIds: string[],
    userId: string | null,
    qrSessionValue: unknown,
    tablet: PairedTablet | null,
  ): Promise<RejoinWaitlistResponseDto> {
    const { org, session } = await this.verifyQrSession(
      organizationSlug,
      qrSessionValue,
    );
    if (tablet) assertTabletFor(tablet, org.id);
    if (!ticketIds.length && !userId) return { ticket: null };

    const ticket = await this.findLatestTicket(
      this.heldBy(org.id, ticketIds, userId),
    );
    if (
      !ticket?.endedAt ||
      !getRejoinUntil(ticket, new Date()) ||
      // 過號前掃的 QR 在離開店裡後仍有效，不能證明人已經回來
      (!tablet && !(session?.scannedAt && session.scannedAt >= ticket.endedAt))
    )
      return { ticket: null };

    const [rejoined] = await this.db.transaction(async (tx) => {
      await this.lockForReturnToQueue(tx, ticket, 'guest');

      const now = new Date();
      const nextInLine = await tx
        .select({
          createdAt: waitlistTicket.createdAt,
          queuedAfter: waitlistTicket.queuedAfter,
        })
        .from(waitlistTicket)
        .where(
          and(
            eq(waitlistTicket.organizationId, org.id),
            eq(waitlistTicket.prefix, ticket.prefix),
            eq(waitlistTicket.status, 'waiting'),
          ),
        )
        .orderBy(queueOrder(waitlistTicket))
        .limit(REJOIN_AHEAD_COUNT);
      const ahead = nextInLine.at(-1);

      return tx
        .update(waitlistTicket)
        .set({
          askedAt: now,
          calledAt: null,
          confirmedAt: null,
          endedAt: null,
          queuedAfter: ahead ? (ahead.queuedAfter ?? ahead.createdAt) : now,
          rejoinedAt: now,
          status: 'waiting',
        })
        .where(
          and(
            eq(waitlistTicket.id, ticket.id),
            eq(waitlistTicket.status, 'noShow'),
            isNull(waitlistTicket.rejoinedAt),
          ),
        )
        .returning()
        .catch((error: unknown) => {
          if (isUniqueViolation(error))
            throw conflictError('waitlistPhoneInQueue', 'guest');
          throw error;
        });
    });
    if (!rejoined) return { ticket: null };

    this.emitUpdated(org.id, null);

    return {
      ticket: this.toTicketResponse(rejoined, await this.countAhead(rejoined)),
    };
  }

  async seatAtTable(
    organizationSlug: string,
    orderQrSessionValue: string | undefined,
    ticketIds: string[],
    userId: string | null,
    tablet: PairedTablet | null,
  ): Promise<SeatWaitlistTicketsResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    if (tablet) assertTabletFor(tablet, org.id, 'order');
    else {
      const session = await this.orderQrService.findSession(
        organizationSlug,
        orderQrSessionValue,
      );
      if (session.mode !== 'dineIn') return { tickets: [] };
    }
    if (!ticketIds.length && !userId) return { tickets: [] };

    const now = new Date();
    const held = this.heldBy(org.id, ticketIds, userId);
    const seat = (where: SQL | undefined) =>
      this.db
        .update(waitlistTicket)
        .set({ endedAt: now, status: 'seated' })
        .where(where)
        .returning();

    let seated = await seat(and(held, eq(waitlistTicket.status, 'called')));
    if (!seated.length) {
      const latest = await this.findLatestTicket(held);
      if (latest && getRejoinUntil(latest, now))
        seated = await seat(
          and(
            eq(waitlistTicket.id, latest.id),
            eq(waitlistTicket.status, 'noShow'),
          ),
        );
    }

    for (const ticket of seated)
      this.emitUpdated(org.id, { id: ticket.id, status: ticket.status });

    return {
      tickets: seated.map((ticket) => this.toTicketResponse(ticket, 0)),
    };
  }

  async transitionTicket(
    organizationSlug: string,
    ticketId: string,
    status: StaffTransitionStatus,
  ): Promise<WaitlistTicketResponseDto> {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'staff');
    const updated = await this.updateStatus(ticket, status, 'staff');

    return this.toTicketResponse(updated, await this.countAhead(updated));
  }

  async updateTicket(
    organizationSlug: string,
    ticketId: string,
    dto: StaffWaitlistTicketDto,
  ): Promise<WaitlistTicketResponseDto> {
    const ticket = await this.findTicket(organizationSlug, ticketId, 'staff');
    if (!isActive(ticket.status))
      throw badRequestError('waitlistTransitionInvalid', 'staff');

    const group = findGroup(WAITLIST_GROUPS, dto.partySize);
    if (!group) throw badRequestError('waitlistPartySizeUnavailable', 'staff');

    const regrouped = group.prefix !== ticket.prefix;
    const email = dto.email || null;

    const updated = await this.db.transaction(async (tx) => {
      await tx
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, ticket.organizationId))
        .for('update');

      const inQueue = await tx.query.waitlistTicket.findFirst({
        where: and(
          eq(waitlistTicket.organizationId, ticket.organizationId),
          eq(waitlistTicket.phoneNumber, dto.phoneNumber),
          inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
          ne(waitlistTicket.id, ticket.id),
        ),
        columns: { id: true },
      });
      if (inQueue) throw conflictError('waitlistPhoneInQueue', 'staff');

      const regroupedAt = new Date();
      const serviceDate = platformDateString(regroupedAt);
      const [{ value: lastNumber }] = regrouped
        ? await tx
            .select({ value: max(waitlistTicket.number) })
            .from(waitlistTicket)
            .where(
              and(
                inTodayQueue(ticket.organizationId),
                eq(waitlistTicket.prefix, group.prefix),
              ),
            )
        : [{ value: null }];

      const [row] = await tx
        .update(waitlistTicket)
        .set({
          email,
          name: dto.name.trim(),
          partySize: dto.partySize,
          phoneNumber: dto.phoneNumber,
          ...(dto.lang && { locale: dto.lang }),
          // 排隊順序與逾時作廢都以 createdAt 計，換組要當成重新取號
          ...(regrouped && {
            askedAt: await this.askedAtOnJoin(
              tx,
              ticket.organizationId,
              group.prefix,
              regroupedAt,
            ),
            calledAt: null,
            confirmedAt: null,
            createdAt: regroupedAt,
            number: (lastNumber || 0) + 1,
            prefix: group.prefix,
            queuedAfter: null,
            rejoinedAt: null,
            serviceDate,
            status: 'waiting' as const,
          }),
        })
        .where(
          and(
            eq(waitlistTicket.id, ticket.id),
            eq(waitlistTicket.status, ticket.status),
          ),
        )
        .returning()
        .catch((error: unknown) => {
          if (isUniqueViolation(error))
            throw conflictError('waitlistPhoneInQueue', 'staff');
          throw error;
        });

      return row;
    });
    if (!updated) throw badRequestError('waitlistTransitionInvalid', 'staff');

    this.emitUpdated(
      updated.organizationId,
      regrouped || email !== ticket.email
        ? { id: updated.id, status: updated.status }
        : null,
    );

    return this.toTicketResponse(updated, await this.countAhead(updated));
  }

  async listAdmin(organizationSlug: string): Promise<AdminWaitlistResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    const now = new Date();

    const settings = await this.settingsOf(org.id);
    const [tickets, specialHours] = await Promise.all([
      this.db
        .select()
        .from(waitlistTicket)
        .where(inTodayQueue(org.id))
        .orderBy(queueOrder(waitlistTicket)),
      this.specialHoursAround(org.id, now),
    ]);

    const waitingRank = new Map<string, number>();
    const boardTickets = waitlistTicketStatusEnum.enumValues.flatMap(
      (status) => {
        const statusTickets = tickets.filter(
          (ticket) => ticket.status === status,
        );

        return isActive(status)
          ? statusTickets.slice(0, ADMIN_BOARD_COLUMN_LIMIT)
          : statusTickets
              .sort(
                (a, b) =>
                  (b.endedAt?.getTime() || 0) - (a.endedAt?.getTime() || 0),
              )
              .slice(
                0,
                status === 'seated'
                  ? ADMIN_BOARD_DONE_COLUMN_LIMIT
                  : ADMIN_BOARD_COLUMN_LIMIT,
              );
      },
    );

    const noticeLang = await this.noticeLangs(boardTickets);

    return {
      ...settings,
      ...this.availabilityAt(org, specialHours, now),
      tickets: boardTickets.map((ticket): AdminWaitlistTicketDto => {
        const rank = waitingRank.get(ticket.prefix) || 0;
        if (ticket.status === 'waiting')
          waitingRank.set(ticket.prefix, rank + 1);

        return {
          ...this.toTicketResponse(
            ticket,
            ticket.status === 'waiting' ? rank : 0,
          ),
          availableTransitions: getAvailableTransitions(ticket.status),
          email: ticket.email,
          lang: noticeLang(ticket),
          name: ticket.name,
          overdue: isOverdue(ticket, now),
          phoneNumber: ticket.phoneNumber,
        };
      }),
    };
  }

  async listTickets(
    organizationSlug: string,
    query: WaitlistTicketPaginationQueryDto = {},
  ): Promise<{ data: WaitlistTicketListItemDto[]; total: number }> {
    const org = await this.getOrgBySlug(organizationSlug);

    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const ticketNumber = sql`${waitlistTicket.prefix} || lpad(${waitlistTicket.number}::text, greatest(3, length(${waitlistTicket.number}::text)), '0')`;
    const fieldMap: Record<string, Column | SQL> = {
      ticketNumber,
      name: waitlistTicket.name,
      phoneNumber: waitlistTicket.phoneNumber,
      email: waitlistTicket.email,
      status: sql`${waitlistTicket.status}::text`,
      partySize: waitlistTicket.partySize,
      createdAt: waitlistTicket.createdAt,
      calledAt: waitlistTicket.calledAt,
      confirmedAt: waitlistTicket.confirmedAt,
      endedAt: waitlistTicket.endedAt,
    };

    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            WAITLIST_TICKET_SORT_NULLS[sortBy],
          ),
          desc(waitlistTicket.createdAt),
          desc(waitlistTicket.id),
        ]
      : [desc(waitlistTicket.createdAt), desc(waitlistTicket.id)];

    const where = and(
      eq(waitlistTicket.organizationId, org.id),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            WAITLIST_TICKET_STRING_FILTER_FIELDS,
            WAITLIST_TICKET_DATE_FILTER_FIELDS,
            WAITLIST_TICKET_ENUM_FILTER_FIELDS,
            WAITLIST_TICKET_NUMBER_FILTER_FIELDS,
            [],
            [],
            [],
            [],
            ['phoneNumber'],
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: WAITLIST_TICKET_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(ticketNumber, `%${escapeLike(value)}%`),
          ilike(waitlistTicket.name, `%${escapeLike(value)}%`),
          buildPhoneFilterCondition(
            waitlistTicket.phoneNumber,
            'contains',
            value,
          ),
          ilike(waitlistTicket.email, `%${escapeLike(value)}%`),
          ilike(
            sql`${waitlistTicket.partySize}::text`,
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(waitlistTicket.createdAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(waitlistTicket.calledAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(waitlistTicket.confirmedAt),
            `%${escapeLike(value)}%`,
          ),
          ilike(
            localTimeText(waitlistTicket.endedAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );

    const [tickets, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(waitlistTicket)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(waitlistTicket).where(where),
    ]);

    const noticeLang = await this.noticeLangs(tickets);

    return {
      data: tickets.map((ticket) => ({
        calledAt: ticket.calledAt,
        confirmedAt: ticket.confirmedAt,
        createdAt: ticket.createdAt,
        email: ticket.email,
        endedAt: ticket.endedAt,
        id: ticket.id,
        lang: noticeLang(ticket),
        name: ticket.name,
        partySize: ticket.partySize,
        phoneNumber: ticket.phoneNumber,
        prefix: ticket.prefix,
        status: ticket.status,
        ticketNumber: formatTicketNumber(ticket.prefix, ticket.number),
      })),
      total,
    };
  }

  async getSettingsBySlug(
    organizationSlug: string,
  ): Promise<WaitlistSettingsResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    return this.settingsOf(org.id);
  }

  async emitNewlyOverdue(since: Date): Promise<void> {
    const now = new Date();
    const tickets = await this.db
      .select({
        calledAt: waitlistTicket.calledAt,
        confirmedAt: waitlistTicket.confirmedAt,
        organizationId: waitlistTicket.organizationId,
        status: waitlistTicket.status,
      })
      .from(waitlistTicket)
      .where(eq(waitlistTicket.status, 'called'));

    const organizationIds = new Set(
      tickets
        .filter((ticket) => isOverdue(ticket, now) && !isOverdue(ticket, since))
        .map(({ organizationId }) => organizationId),
    );

    for (const organizationId of organizationIds)
      this.emitUpdated(organizationId, null);
  }

  async getStats(
    organizationSlug: string,
    since: Date,
    until?: Date,
  ): Promise<WaitlistStatsResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    const inPeriod = sql`organization_id = ${org.id} AND created_at >= ${utcTimestampParam(since)}${
      until ? sql` AND created_at < ${utcTimestampParam(until)}` : sql``
    }`;

    const [{ rows: summaryRows }, { rows: hourlyRows }] = await Promise.all([
      this.db.execute<{
        cancelled: number;
        expired: number;
        medianWaitSeconds: number | null;
        noShow: number;
        seated: number;
        total: number;
      }>(sql`
        SELECT
          COUNT(*)::int AS total,
          (COUNT(*) FILTER (WHERE status = 'seated'))::int AS seated,
          (COUNT(*) FILTER (WHERE status = 'noShow'))::int AS "noShow",
          (COUNT(*) FILTER (WHERE status = 'cancelled'))::int AS cancelled,
          (COUNT(*) FILTER (WHERE status = 'expired'))::int AS expired,
          PERCENTILE_CONT(0.5) WITHIN GROUP (
            ORDER BY EXTRACT(EPOCH FROM ended_at - created_at)
          ) FILTER (WHERE status = 'seated') AS "medianWaitSeconds"
        FROM waitlist_ticket
        WHERE ${inPeriod}
      `),
      this.db.execute<{ count: number; hour: number }>(sql`
        SELECT
          EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE})::int AS hour,
          COUNT(*)::int AS count
        FROM waitlist_ticket
        WHERE ${inPeriod}
        GROUP BY hour
      `),
    ]);

    const { medianWaitSeconds, ...counts } = summaryRows[0];
    const hourlyTickets = Array<number>(24).fill(0);
    for (const { count, hour } of hourlyRows) hourlyTickets[hour] = count;

    return {
      ...counts,
      medianWaitMinutes:
        medianWaitSeconds === null
          ? null
          : Math.round(Number(medianWaitSeconds) / 60),
      hourlyTickets,
    };
  }

  async expireStaleTickets(now = new Date()): Promise<number> {
    const isActiveTicket = inArray(waitlistTicket.status, [
      ...WAITLIST_ACTIVE_STATUSES,
    ]);
    const organizations = await this.db
      .selectDistinct({
        id: organization.id,
        openingHours: organization.openingHours,
      })
      .from(organization)
      .innerJoin(
        waitlistTicket,
        eq(waitlistTicket.organizationId, organization.id),
      )
      .where(isActiveTicket);
    if (!organizations.length) return 0;

    const specialHours = await findSpecialHoursByOrganization(
      this.db,
      organizations.map(({ id }) => id),
      new Date(now.getTime() - 2 * DAY_MS),
      new Date(now.getTime() + DAY_MS),
    );
    const expired = await this.db
      .update(waitlistTicket)
      .set({ endedAt: now, status: 'expired' })
      .where(
        and(
          isActiveTicket,
          or(
            ...organizations.map(({ id, openingHours }) =>
              and(
                eq(waitlistTicket.organizationId, id),
                lt(
                  waitlistTicket.createdAt,
                  staleTicketCutoff(
                    openingHours,
                    specialHours.get(id) ?? [],
                    now,
                  ),
                ),
              ),
            ),
          ),
        ),
      )
      .returning({ organizationId: waitlistTicket.organizationId });

    for (const organizationId of new Set(
      expired.map(({ organizationId }) => organizationId),
    ))
      this.emitUpdated(organizationId, null);

    return expired.length;
  }

  // 候位結束後個資已無使用目的；保留其餘欄位供統計，稽核紀錄裡的同欄位一併清除
  async erasePersonalData(): Promise<number> {
    const cutoff = new Date(Date.now() - PERSONAL_DATA_RETENTION_MS);

    return this.db.transaction(async (tx) => {
      await tx
        .update(auditLog)
        .set({ changes: sql`${auditLog.changes} - 'idempotencyFingerprint'` })
        .where(
          and(
            eq(auditLog.resource, 'waitlistTicket'),
            sql`${auditLog.changes} ? 'idempotencyFingerprint'`,
          ),
        );

      const erased = await tx
        .update(waitlistTicket)
        .set({
          email: null,
          idempotencyFingerprint: null,
          name: null,
          phoneNumber: null,
        })
        .where(
          and(
            inArray(waitlistTicket.status, [...WAITLIST_ENDED_STATUSES]),
            lt(
              sql`COALESCE(${waitlistTicket.endedAt}, ${waitlistTicket.createdAt})`,
              utcTimestampParam(cutoff),
            ),
            or(
              isNotNull(waitlistTicket.name),
              isNotNull(waitlistTicket.phoneNumber),
              isNotNull(waitlistTicket.email),
            ),
          ),
        )
        .returning({ id: waitlistTicket.id });
      if (!erased.length) return 0;

      await tx
        .update(auditLog)
        .set({
          changes: sql`${auditLog.changes} - 'email' - 'name' - 'phoneNumber'`,
        })
        .where(
          and(
            eq(auditLog.resource, 'waitlistTicket'),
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
