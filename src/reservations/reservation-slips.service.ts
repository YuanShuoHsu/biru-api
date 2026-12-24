import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  ne,
  notExists,
} from 'drizzle-orm';

import {
  DAY_MS,
  platformClock,
  platformDateString,
} from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import { findSpecialHoursByOrganization } from '../common/utils/organizations.js';
import { printer } from '../db/schema/printers.js';
import {
  type Reservation,
  reservation,
  reservationPrintJob,
  reservationTable,
} from '../db/schema/reservations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { ReservationSlipVoidedEvent } from '../events/reservation-slip-voided.event.js';
import { assertInvoicePrinterOnline } from '../orders/online-invoice-printer.js';
import { claimPrintJobs, reportPrintJobs } from '../printers/print-jobs.js';
import {
  type PrintJobSource,
  PrintersService,
} from '../printers/printers.service.js';
import {
  newPrintJobId,
  type PrintEntry,
  type PrintResult,
} from '../printers/server-direct-print.js';

import type { ReservationSlipStatus } from './dto/admin-reservation.dto.js';
import { conflictError, notFoundError } from './reservation-errors.js';
import { LATE_HOLD_MINUTES, maskName } from './reservation-rules.js';
import { createReservationSlips } from './reservation-slip.js';
import { closedBySpecialHours } from './special-hours-closure.js';

const isPrintable = (
  {
    endAt,
    serviceDate,
    status,
  }: Pick<Reservation, 'endAt' | 'serviceDate' | 'status'>,
  now: Date,
): boolean =>
  status === 'booked' &&
  now < endAt &&
  currentServiceDates(now).includes(serviceDate);

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

const MINUTE_MS = 60_000;

// 印表機離線再久，當天恢復後都要補印；已經用不到的在產生內容時才剔除
const SLIP_EXPIRES_MS = DAY_MS;

// 每張是一整張點陣圖，一次給太多會讓同一台印表機的發票等太久
const MAX_JOBS_PER_POLL = 5;

const validJobs = ne(reservationPrintJob.status, 'cancelled');

const inFlightOnly = {
  target: reservationPrintJob.reservationId,
  where: inArray(reservationPrintJob.status, ['queued', 'sent']),
};

// 前一個營業日跨過午夜的訂位，日期仍是前一天
const currentServiceDates = (now: Date): string[] => [
  platformDateString(now),
  platformDateString(new Date(now.getTime() - DAY_MS)),
];

/**
 * 訂位取消、未到、改時間或換桌前呼叫，讓舊的小單失效；仍是已訂位的會重新印一張。
 * 舊的可能已經放在桌上時，回傳要請店員收掉的桌位與時間
 */
export const voidReservationSlips = async (
  tx: Tx,
  reservationId: string,
): Promise<ReservationSlipVoidedEvent | null> => {
  const where = and(
    eq(reservationPrintJob.reservationId, reservationId),
    validJobs,
  );
  const jobs = await tx
    .select({ status: reservationPrintJob.status })
    .from(reservationPrintJob)
    .where(where)
    .for('update');
  if (!jobs.length) return null;

  await tx
    .update(reservationPrintJob)
    .set({ finishedAt: new Date(), status: 'cancelled' })
    .where(where);
  if (jobs.every(({ status }) => status === 'queued')) return null;

  const tables = await tx
    .select({
      organizationId: reservationTable.organizationId,
      startAt: reservationTable.startAt,
      tableNumber: reservationTable.tableNumber,
    })
    .from(reservationTable)
    .where(eq(reservationTable.reservationId, reservationId))
    .orderBy(asc(reservationTable.tableNumber));
  if (!tables.length) return null;

  return {
    organizationId: tables[0].organizationId,
    reservationId,
    startAt: tables[0].startAt,
    tableNumbers: tables.map(({ tableNumber }) => tableNumber),
  };
};

@Injectable()
export class ReservationSlipsService implements PrintJobSource {
  private readonly logger = new Logger(ReservationSlipsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    printersService: PrintersService,
  ) {
    printersService.registerSource('invoice', this);
  }

  /** 開店後，把今天還沒有小單的訂位排進發票機；當天才成立、改時間或換桌的也由這裡補印 */
  async enqueueDue(now = new Date()): Promise<number> {
    const due = await this.db.query.reservation.findMany({
      where: and(
        eq(reservation.status, 'booked'),
        inArray(reservation.serviceDate, currentServiceDates(now)),
        gt(
          reservation.startAt,
          new Date(now.getTime() - LATE_HOLD_MINUTES * MINUTE_MS),
        ),
        exists(
          this.db
            .select({ id: printer.id })
            .from(printer)
            .where(
              and(
                eq(printer.organizationId, reservation.organizationId),
                eq(printer.purpose, 'invoice'),
              ),
            ),
        ),
        notExists(
          this.db
            .select({ id: reservationPrintJob.id })
            .from(reservationPrintJob)
            .where(
              and(
                eq(reservationPrintJob.reservationId, reservation.id),
                validJobs,
              ),
            ),
        ),
      ),
      columns: {
        endAt: true,
        id: true,
        organizationId: true,
        partySize: true,
        serviceDate: true,
        startAt: true,
      },
      with: { organization: { columns: { openingHours: true } } },
      orderBy: [asc(reservation.startAt), asc(reservation.id)],
    });
    if (!due.length) return 0;

    const specialHours = await findSpecialHoursByOrganization(
      this.db,
      [...new Set(due.map(({ organizationId }) => organizationId))],
      new Date(now.getTime() - 2 * DAY_MS),
      new Date(now.getTime() + 2 * DAY_MS),
    );
    const printable = due.filter(
      ({ organization: { openingHours }, organizationId, ...found }) => {
        const special = specialHours.get(organizationId) ?? [];

        return (
          openingCalendar(openingHours, special)
            .openingIntervals(Date.parse(found.serviceDate) / DAY_MS)
            .some(
              ({ closesAt, opensAt }) => opensAt <= now && now < closesAt,
            ) && !closedBySpecialHours(openingHours, special)(found)
        );
      },
    );
    if (!printable.length) return 0;

    const enqueued = await this.db
      .insert(reservationPrintJob)
      .values(
        printable.map(({ id, organizationId }, index) => ({
          createdAt: new Date(now.getTime() + index),
          id: newPrintJobId(),
          organizationId,
          reservationId: id,
        })),
      )
      .onConflictDoNothing(inFlightOnly)
      .returning({ id: reservationPrintJob.id });

    return enqueued.length;
  }

  async reprint(organizationId: string, reservationId: string): Promise<void> {
    const found = await this.db.query.reservation.findFirst({
      where: and(
        eq(reservation.id, reservationId),
        eq(reservation.organizationId, organizationId),
      ),
      columns: { endAt: true, serviceDate: true, status: true },
    });
    if (!found) throw notFoundError('reservationNotFound');
    if (!isPrintable(found, new Date()))
      throw conflictError('reservationTransitionInvalid');

    await assertInvoicePrinterOnline(this.db, organizationId);

    await this.db
      .insert(reservationPrintJob)
      .values({ id: newPrintJobId(), organizationId, reservationId })
      .onConflictDoNothing(inFlightOnly);
  }

  /** 每筆訂位最近一張有效小單的狀態；還不用印的沒有 */
  async findStatuses(
    reservationIds: string[],
  ): Promise<Map<string, ReservationSlipStatus>> {
    if (!reservationIds.length) return new Map();

    const jobs = await this.db
      .selectDistinctOn([reservationPrintJob.reservationId], {
        reservationId: reservationPrintJob.reservationId,
        status: reservationPrintJob.status,
      })
      .from(reservationPrintJob)
      .where(
        and(
          inArray(reservationPrintJob.reservationId, reservationIds),
          validJobs,
        ),
      )
      .orderBy(
        reservationPrintJob.reservationId,
        desc(reservationPrintJob.createdAt),
      );

    return new Map(
      jobs.map(({ reservationId, status }) => [
        reservationId,
        status === 'printed' || status === 'unknown' ? status : 'pending',
      ]),
    );
  }

  async poll({ organizationId }: { organizationId: string }) {
    const ids = await claimPrintJobs(
      this.db,
      reservationPrintJob,
      organizationId,
      { expiresMs: SLIP_EXPIRES_MS, limit: MAX_JOBS_PER_POLL },
    );
    if (!ids.length) return [];

    const jobs = await this.db.query.reservationPrintJob.findMany({
      // 領取後訂位可能剛改時間或取消，小單已經作廢
      where: and(
        inArray(reservationPrintJob.id, ids),
        eq(reservationPrintJob.status, 'sent'),
      ),
      columns: { id: true },
      with: {
        organization: { columns: { name: true } },
        reservation: {
          columns: {
            endAt: true,
            name: true,
            partySize: true,
            serviceDate: true,
            startAt: true,
            status: true,
          },
          with: { tables: { columns: { tableNumber: true } } },
        },
      },
      orderBy: asc(reservationPrintJob.createdAt),
    });
    if (!jobs.length) return [];

    const slipOf = createReservationSlips(jobs[0].organization.name);
    const now = new Date();
    const entries: PrintEntry[] = [];

    for (const { id, reservation: found } of jobs) {
      const printable = isPrintable(found, now);
      try {
        if (printable) {
          entries.push({
            id,
            receipt: slipOf({
              maskedName: found.name && maskName(found.name),
              partySize: found.partySize,
              tableNumbers: found.tables
                .map(({ tableNumber }) => tableNumber)
                .toSorted((a, b) => a - b),
              time: platformClock(found.startAt),
            }),
          });
          continue;
        }
      } catch (error) {
        this.logger.error(
          `預約小單 ${id} 無法產生`,
          error instanceof Error ? error.stack : String(error),
        );
      }

      // 產生失敗的不能取消，否則每分鐘都會重新排印
      await this.db
        .update(reservationPrintJob)
        .set({ finishedAt: now, status: printable ? 'unknown' : 'cancelled' })
        .where(eq(reservationPrintJob.id, id));
    }

    return entries;
  }

  report(
    { organizationId }: { organizationId: string },
    results: PrintResult[],
  ): Promise<PrintResult[]> {
    return reportPrintJobs(
      this.db,
      reservationPrintJob,
      organizationId,
      results,
    );
  }
}
