import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { and, asc, eq, gt, inArray, isNull, lt, lte, ne } from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import {
  findSpecialHours,
  lockOrganization,
} from '../common/utils/organizations.js';
import { pgErrorCode } from '../common/utils/pg-errors.js';
import { diningTable } from '../db/schema/dining-tables.js';
import { organization } from '../db/schema/organizations.js';
import {
  RESERVATION_ACTIVE_STATUSES,
  type Reservation,
  reservation,
  reservationTable,
} from '../db/schema/reservations.js';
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

import type {
  AdminReservationDto,
  AdminReservationsResponseDto,
  OverdueReservationDayDto,
  ReservedTableDto,
} from './dto/admin-reservation.dto.js';
import { reservationClosure } from './reservation-closure.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './reservation-errors.js';
import {
  checkInOpensAt,
  GROUP_DINING_MINUTES,
  heldUntil,
  LATE_HOLD_MINUTES,
  TABLE_IN_USE_NOTICE_MINUTES,
} from './reservation-rules.js';
import {
  ReservationSlipsService,
  voidReservationSlips,
} from './reservation-slips.service.js';
import {
  canDepart,
  isOverdue,
  type StaffReservationStatus,
  staffTransitions,
} from './reservation-transitions.js';
import { findTablesInUse } from './tables-in-use.js';

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

const MINUTE_MS = 60_000;

const sortedTableNumbers = (tables: { tableNumber: number }[]) =>
  tables.map(({ tableNumber }) => tableNumber).toSorted((a, b) => a - b);

// 桌位在同一時段已經有其他訂位時，資料庫的 EXCLUDE 會擋下
const rejectTaken = (error: unknown): never => {
  if (pgErrorCode(error) === '23P01')
    throw conflictError('reservationTableTaken');
  throw error;
};

@Injectable()
export class AdminReservationsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly reservationSlipsService: ReservationSlipsService,
  ) {}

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

  private async closureBetween(
    db: Pick<DrizzleDB, 'query'>,
    organizationId: string,
    from: Date,
    through: Date,
  ) {
    const org = await db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { openingHours: true },
    });

    return reservationClosure(
      org?.openingHours ?? null,
      await findSpecialHours(db, organizationId, from, through),
    );
  }

  async findDay(
    organizationId: string,
    date?: string,
  ): Promise<AdminReservationsResponseDto> {
    const now = new Date();
    const serviceDate = date ?? platformDateString(now);
    const dayStart = new Date(serviceDate);
    const [reservations, closedBy, isTableInUse] = await Promise.all([
      this.db.query.reservation.findMany({
        where: and(
          eq(reservation.organizationId, organizationId),
          eq(reservation.serviceDate, serviceDate),
        ),
        with: { tables: { columns: { tableNumber: true } } },
        orderBy: [asc(reservation.startAt), asc(reservation.createdAt)],
      }),
      this.closureBetween(
        this.db,
        organizationId,
        new Date(dayStart.getTime() - DAY_MS),
        new Date(dayStart.getTime() + 2 * DAY_MS),
      ),
      findTablesInUse(this.db, [organizationId], now),
    ]);
    const slips = await this.reservationSlipsService.findStatuses(
      reservations.map(({ id }) => id),
    );

    return {
      date: serviceDate,
      reservations: reservations.map(({ tables, ...found }) => {
        const row = {
          ...found,
          closedBy: found.status === 'booked' ? closedBy(found) : null,
        };
        const tableNumbers = sortedTableNumbers(tables);

        return {
          availableTransitions: staffTransitions(row, now),
          canDepart: canDepart(row, now),
          cancelReason: row.cancelReason,
          checkInOpensAt: checkInOpensAt(row.startAt),
          closedBy: row.closedBy,
          departedAt: row.status === 'seated' ? row.endedAt : null,
          endAt: row.endAt,
          heldUntil: heldUntil(row.startAt),
          id: row.id,
          keptAt: row.keptAt,
          name: row.name,
          note: row.note,
          overdue: isOverdue(row, now),
          partySize: row.partySize,
          phoneNumber: row.phoneNumber,
          seatedAt: row.seatedAt,
          serviceDate: row.serviceDate,
          slipStatus:
            row.status === 'booked' ? (slips.get(row.id) ?? null) : null,
          startAt: row.startAt,
          status: row.status,
          tableInUse: isTableInUse({ ...row, tableNumbers }),
          tableNumbers,
        } satisfies AdminReservationDto;
      }),
    };
  }

  async findOverdueDays(
    organizationId: string,
  ): Promise<OverdueReservationDayDto[]> {
    const now = new Date();
    const booked = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.organizationId, organizationId),
        eq(reservation.status, 'booked'),
        lt(reservation.serviceDate, platformDateString(now)),
      ),
      columns: {
        endAt: true,
        partySize: true,
        serviceDate: true,
        startAt: true,
        status: true,
      },
      orderBy: asc(reservation.serviceDate),
    });
    if (!booked.length) return [];

    const closedBy = await this.closureBetween(
      this.db,
      organizationId,
      new Date(Date.parse(booked[0].serviceDate) - DAY_MS),
      new Date(now.getTime() + DAY_MS),
    );
    const counts = new Map<string, number>();
    for (const row of booked)
      if (isOverdue({ ...row, closedBy: closedBy(row) }, now))
        counts.set(row.serviceDate, (counts.get(row.serviceDate) ?? 0) + 1);

    return [...counts].map(([date, count]) => ({ count, date }));
  }

  async findTables(organizationId: string): Promise<ReservedTableDto[]> {
    const now = new Date();
    const [tables, reserved] = await Promise.all([
      this.db.query.diningTable.findMany({
        where: eq(diningTable.organizationId, organizationId),
        columns: { maxPartySize: true, minPartySize: true, tableNumber: true },
        orderBy: asc(diningTable.tableNumber),
      }),
      this.db
        .select({
          endAt: reservationTable.endAt,
          name: reservation.name,
          reservationId: reservation.id,
          reservedAt: reservation.startAt,
          serviceDate: reservation.serviceDate,
          startAt: reservationTable.startAt,
          status: reservationTable.status,
          tableNumber: reservationTable.tableNumber,
        })
        .from(reservationTable)
        .innerJoin(
          reservation,
          eq(reservation.id, reservationTable.reservationId),
        )
        .where(
          and(
            eq(reservationTable.organizationId, organizationId),
            inArray(reservationTable.status, ['booked', 'seated']),
            gt(reservationTable.endAt, now),
            lte(reservation.serviceDate, platformDateString(now)),
          ),
        )
        .orderBy(asc(reservationTable.startAt)),
    ]);

    return tables.map((table) => {
      const own = reserved.filter(
        ({ tableNumber }) => tableNumber === table.tableNumber,
      );
      const nextStartAt =
        own.find(({ status }) => status === 'booked')?.startAt ?? null;
      const seated = own.find(({ status }) => status === 'seated');
      const seatedUntil = seated?.endAt ?? null;

      return {
        ...table,
        nextStartAt,
        seatedReservation: seated
          ? {
              id: seated.reservationId,
              name: seated.name,
              startAt: seated.reservedAt,
              tableNumbers: sortedTableNumbers(
                reserved.filter(
                  ({ reservationId }) => reservationId === seated.reservationId,
                ),
              ),
            }
          : null,
        seatedUntil,
        walkIn: seatedUntil
          ? 'unavailable'
          : !nextStartAt
            ? 'any'
            : nextStartAt.getTime() - now.getTime() >=
                GROUP_DINING_MINUTES * MINUTE_MS
              ? 'group'
              : 'unavailable',
      };
    });
  }

  /** 和客人訂位排隊處理，並以鎖定後的時間與狀態為準 */
  private async lock(
    tx: Tx,
    organizationId: string,
    id: string,
  ): Promise<Reservation> {
    await lockOrganization(tx, organizationId);
    const [locked] = await tx
      .select()
      .from(reservation)
      .where(
        and(
          eq(reservation.id, id),
          eq(reservation.organizationId, organizationId),
        ),
      )
      .for('update');
    if (!locked) throw notFoundError('reservationNotFound');

    return locked;
  }

  private async yieldRebookedTables(
    tx: Tx,
    { endAt, id, organizationId, startAt }: Reservation,
    now: Date,
  ): Promise<void> {
    const own = await tx.query.reservationTable.findMany({
      where: eq(reservationTable.reservationId, id),
      columns: { id: true, tableNumber: true },
    });
    const rebooked = await tx.query.reservationTable.findMany({
      where: and(
        eq(reservationTable.organizationId, organizationId),
        ne(reservationTable.reservationId, id),
        inArray(reservationTable.status, [...RESERVATION_ACTIVE_STATUSES]),
        lt(reservationTable.startAt, endAt),
        gt(reservationTable.endAt, startAt),
        lt(reservationTable.startAt, reservationTable.endAt),
      ),
      columns: { endAt: true, startAt: true, tableNumber: true },
      orderBy: asc(reservationTable.startAt),
    });

    for (const { id: tableId, tableNumber } of own) {
      const others = rebooked.filter(
        (other) => other.tableNumber === tableNumber,
      );
      // 下一組正在用這張桌時不縮短，留給 EXCLUDE 擋下，請店員先幫那一組換桌
      const inUse = others.some(
        (other) => other.startAt <= now && now < other.endAt,
      );
      const until = (inUse ? null : others[0]?.startAt) ?? endAt;
      await tx
        .update(reservationTable)
        .set({ endAt: until < startAt ? startAt : until, startAt })
        .where(eq(reservationTable.id, tableId));
    }
  }

  async transition(
    organizationId: string,
    id: string,
    status: StaffReservationStatus,
  ): Promise<void> {
    const now = new Date();
    const { previousStatus, voided } = await this.db
      .transaction(async (tx) => {
        const locked = await this.lock(tx, organizationId, id);
        const closedBy =
          locked.status === 'booked'
            ? (
                await this.closureBetween(
                  tx,
                  organizationId,
                  new Date(locked.startAt.getTime() - DAY_MS),
                  new Date(locked.endAt.getTime() + DAY_MS),
                )
              )(locked)
            : null;
        if (!staffTransitions({ ...locked, closedBy }, now).includes(status))
          throw conflictError('reservationTransitionInvalid');

        const voided =
          status === 'cancelled' || status === 'noShow'
            ? await voidReservationSlips(tx, id)
            : null;
        if (locked.status === 'noShow' || locked.endedAt)
          await this.yieldRebookedTables(tx, locked, now);

        await tx
          .update(reservation)
          .set({
            cancelledAt: status === 'cancelled' ? now : null,
            cancelReason:
              status === 'cancelled'
                ? closedBy
                  ? 'storeClosed'
                  : 'staff'
                : null,
            endedAt: status === 'cancelled' || status === 'noShow' ? now : null,
            seatedAt:
              status === 'seated'
                ? (locked.seatedAt ??
                  (now < locked.endAt ? now : locked.startAt))
                : null,
            status,
          })
          .where(eq(reservation.id, id));

        return { previousStatus: locked.status, voided };
      })
      .catch(rejectTaken);

    this.emitSlipVoided(voided);
    const change =
      previousStatus === 'noShow'
        ? 'noShowCorrected'
        : status === 'booked'
          ? 'restored'
          : status;
    this.emit(change, { id, organizationId });
  }

  async depart(organizationId: string, id: string): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const locked = await this.lock(tx, organizationId, id);
      if (!canDepart(locked, now))
        throw conflictError('reservationTransitionInvalid');

      await tx
        .update(reservationTable)
        .set({ endAt: now, startAt: now })
        .where(eq(reservationTable.reservationId, id));
      await tx
        .update(reservation)
        .set({ endedAt: now })
        .where(eq(reservation.id, id));
    });

    this.emit('departed', { id, organizationId });
  }

  /** 臨時公休取消訂位，客人不記點；已經不是已訂位時回傳 false */
  async cancelForStoreClosed(
    organizationId: string,
    id: string,
  ): Promise<boolean> {
    const now = new Date();
    const cancelled = await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(reservation)
        .set({
          cancelledAt: now,
          cancelReason: 'storeClosed',
          endedAt: now,
          status: 'cancelled',
        })
        .where(
          and(
            eq(reservation.id, id),
            eq(reservation.organizationId, organizationId),
            eq(reservation.status, 'booked'),
          ),
        )
        .returning({ id: reservation.id });

      return updated && { slipVoided: await voidReservationSlips(tx, id) };
    });
    if (!cancelled) return false;

    this.emitSlipVoided(cancelled.slipVoided);
    this.emit('cancelled', { id, organizationId });

    return true;
  }

  async move(
    organizationId: string,
    id: string,
    tableNumbers: number[],
  ): Promise<void> {
    const { moved, slipVoided } = await this.db
      .transaction(async (tx) => {
        const { endAt, endedAt, startAt, status } = await this.lock(
          tx,
          organizationId,
          id,
        );
        if (
          (status !== 'booked' && status !== 'seated') ||
          endedAt ||
          endAt.getTime() <= Date.now()
        )
          throw conflictError('reservationTransitionInvalid');

        const known = await tx.query.diningTable.findMany({
          where: and(
            eq(diningTable.organizationId, organizationId),
            inArray(diningTable.tableNumber, tableNumbers),
          ),
          columns: { id: true },
        });
        if (known.length !== tableNumbers.length)
          throw badRequestError('reservationTableUnknown');

        const current = await tx.query.reservationTable.findMany({
          where: eq(reservationTable.reservationId, id),
          columns: { tableNumber: true },
        });
        if (
          current.length === tableNumbers.length &&
          current.every(({ tableNumber }) => tableNumbers.includes(tableNumber))
        )
          return { moved: false, slipVoided: null };

        const voided = await voidReservationSlips(tx, id);
        await tx
          .delete(reservationTable)
          .where(eq(reservationTable.reservationId, id));
        await tx.insert(reservationTable).values(
          tableNumbers.map((tableNumber) => ({
            endAt,
            id: randomUUID(),
            organizationId,
            reservationId: id,
            startAt,
            status,
            tableNumber,
          })),
        );
        await tx
          .update(reservation)
          .set({ tableInUseNotifiedAt: null })
          .where(eq(reservation.id, id));

        return { moved: true, slipVoided: status === 'booked' ? voided : null };
      })
      .catch(rejectTaken);
    if (!moved) return;

    this.emitSlipVoided(slipVoided);
    this.emit('moved', { id, organizationId });
  }

  /** 剛過遲到保留時間的訂位，讓開著的訂位頁重新整理出「已逾時」 */
  async emitNewlyOverdue(since: Date): Promise<void> {
    const holdMs = LATE_HOLD_MINUTES * MINUTE_MS;
    const overdue = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.status, 'booked'),
        gt(reservation.startAt, new Date(since.getTime() - holdMs)),
        lte(reservation.startAt, new Date(Date.now() - holdMs)),
      ),
      columns: { id: true, organizationId: true },
    });

    for (const found of overdue) this.emit('overdue', found);
  }

  /** 快開始但桌上還有其他客人、還沒通知過店員的訂位，標記為已通知 */
  async claimTablesInUse() {
    const now = new Date();
    const upcoming = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.status, 'booked'),
        isNull(reservation.tableInUseNotifiedAt),
        gt(reservation.endAt, now),
        lte(
          reservation.startAt,
          new Date(now.getTime() + TABLE_IN_USE_NOTICE_MINUTES * MINUTE_MS),
        ),
      ),
      with: { tables: { columns: { tableNumber: true } } },
    });
    const isTableInUse = await findTablesInUse(
      this.db,
      [...new Set(upcoming.map(({ organizationId }) => organizationId))],
      now,
    );
    const due = upcoming
      .map(({ tables, ...row }) => ({
        ...row,
        tableNumbers: sortedTableNumbers(tables),
      }))
      .filter(isTableInUse);
    if (!due.length) return [];

    const claimed = await this.db
      .update(reservation)
      .set({ tableInUseNotifiedAt: now })
      .where(
        and(
          inArray(
            reservation.id,
            due.map(({ id }) => id),
          ),
          eq(reservation.status, 'booked'),
          isNull(reservation.tableInUseNotifiedAt),
        ),
      )
      .returning({ id: reservation.id });
    const claimedIds = new Set(claimed.map(({ id }) => id));
    const notified = due.filter(({ id }) => claimedIds.has(id));
    for (const found of notified) this.emit('tableInUse', found);

    return notified.map(({ id, organizationId, startAt, tableNumbers }) => ({
      id,
      organizationId,
      startAt,
      tableNumbers,
    }));
  }
}
