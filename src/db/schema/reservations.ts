import { relations, sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';
import { printJobStatusEnum } from './printers.js';
import { user } from './users.js';

export const RESERVATION_ACTIVE_STATUSES = ['booked', 'seated'] as const;
export const reservationStatusEnum = pgEnum('reservation_status', [
  ...RESERVATION_ACTIVE_STATUSES,
  'noShow',
  'cancelled',
]);
export type ReservationStatus =
  (typeof reservationStatusEnum.enumValues)[number];

export const reservationCancelReasonEnum = pgEnum('reservation_cancel_reason', [
  'customer',
  'staff',
  'storeClosed',
]);
export type ReservationCancelReason =
  (typeof reservationCancelReasonEnum.enumValues)[number];

export const reservation = pgTable(
  'reservation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    serviceDate: date('service_date').notNull(),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    partySize: integer('party_size').notNull(),
    name: text('name'),
    phoneNumber: text('phone_number'),
    note: text('note'),
    status: reservationStatusEnum('status').notNull().default('booked'),
    cancelReason: reservationCancelReasonEnum('cancel_reason'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    keptAt: timestamp('kept_at', { withTimezone: true }),
    seatedAt: timestamp('seated_at', { withTimezone: true }),
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
    tableInUseNotifiedAt: timestamp('table_in_use_notified_at', {
      withTimezone: true,
    }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    idempotencyKey: text('idempotency_key'),
    ...timestamps,
  },
  (table) => [
    // reservation_table 的複合外鍵要參照它，狀態才會跟著更新
    unique('reservation_id_status_unique').on(table.id, table.status),
    uniqueIndex('reservation_userId_idempotencyKey_unique').on(
      table.userId,
      table.idempotencyKey,
    ),
    index('reservation_organizationId_serviceDate_idx').on(
      table.organizationId,
      table.serviceDate,
    ),
    index('reservation_userId_startAt_idx').on(table.userId, table.startAt),
    index('reservation_booked_startAt_idx')
      .on(table.startAt)
      .where(sql`${table.status} = 'booked'`),
    index('reservation_personal_data_idx')
      .on(sql`COALESCE(${table.endedAt}, ${table.endAt})`)
      .where(
        sql`${table.name} IS NOT NULL OR ${table.phoneNumber} IS NOT NULL OR ${table.note} IS NOT NULL`,
      ),
    check('reservation_party_size_positive', sql`${table.partySize} > 0`),
    check('reservation_time_range', sql`${table.startAt} < ${table.endAt}`),
    check(
      'reservation_cancel_reason_required',
      sql`(${table.status} = 'cancelled') = (${table.cancelReason} is not null and ${table.cancelledAt} is not null)`,
    ),
  ],
).enableRLS();

export type Reservation = typeof reservation.$inferSelect;

export const reservationTable = pgTable(
  'reservation_table',
  {
    id: text('id').primaryKey(),
    reservationId: text('reservation_id').notNull(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    tableNumber: integer('table_number').notNull(),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    status: reservationStatusEnum('status').notNull(),
  },
  (table) => [
    // 同一桌同時段不能重疊的 EXCLUDE 只列計 booked／seated，drizzle 沒有對應的寫法，寫在 migration
    foreignKey({
      name: 'reservation_table_reservation_fk',
      columns: [table.reservationId, table.status],
      foreignColumns: [reservation.id, reservation.status],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    uniqueIndex('reservationTable_reservationId_tableNumber_idx').on(
      table.reservationId,
      table.tableNumber,
    ),
  ],
).enableRLS();

export type ReservationTable = typeof reservationTable.$inferSelect;

export const reservationPrintJob = pgTable(
  'reservation_print_job',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    reservationId: text('reservation_id')
      .notNull()
      .references(() => reservation.id, { onDelete: 'cascade' }),
    status: printJobStatusEnum('status').notNull().default('queued'),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at'),
    finishedAt: timestamp('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('reservationPrintJob_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    uniqueIndex('reservationPrintJob_inFlight_idx')
      .on(table.reservationId)
      .where(sql`${table.status} in ('queued', 'sent')`),
  ],
).enableRLS();

export const reservationRelations = relations(reservation, ({ many, one }) => ({
  organization: one(organization, {
    fields: [reservation.organizationId],
    references: [organization.id],
  }),
  tables: many(reservationTable),
  user: one(user, { fields: [reservation.userId], references: [user.id] }),
}));

export const reservationTableRelations = relations(
  reservationTable,
  ({ one }) => ({
    reservation: one(reservation, {
      fields: [reservationTable.reservationId],
      references: [reservation.id],
    }),
  }),
);

export const reservationPrintJobRelations = relations(
  reservationPrintJob,
  ({ one }) => ({
    organization: one(organization, {
      fields: [reservationPrintJob.organizationId],
      references: [organization.id],
    }),
    reservation: one(reservation, {
      fields: [reservationPrintJob.reservationId],
      references: [reservation.id],
    }),
  }),
);
