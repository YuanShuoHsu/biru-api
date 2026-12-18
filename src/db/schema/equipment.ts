import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { menuItem } from './menus.js';
import { organization } from './organizations.js';
import { user } from './users.js';

export const equipment = pgTable(
  'equipment',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    brand: text('brand'),
    model: text('model'),
    purchasedOn: date('purchased_on'),
    note: text('note'),
    ...timestamps,
  },
  (table) => [index('equipment_organizationId_idx').on(table.organizationId)],
).enableRLS();

export type Equipment = typeof equipment.$inferSelect;

export const equipmentMaintenanceTask = pgTable(
  'equipment_maintenance_task',
  {
    id: text('id').primaryKey(),
    equipmentId: text('equipment_id')
      .notNull()
      .references(() => equipment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    intervalDays: integer('interval_days'),
    intervalServings: integer('interval_servings'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('equipmentMaintenanceTask_equipmentId_idx').on(table.equipmentId),
    check(
      'equipment_maintenance_task_interval_required',
      sql`${table.intervalDays} is not null or ${table.intervalServings} is not null`,
    ),
  ],
).enableRLS();

export type EquipmentMaintenanceTask =
  typeof equipmentMaintenanceTask.$inferSelect;

export const equipmentMaintenanceTaskMenuItem = pgTable(
  'equipment_maintenance_task_menu_item',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => equipmentMaintenanceTask.id, { onDelete: 'cascade' }),
    menuItemId: text('menu_item_id')
      .notNull()
      .references(() => menuItem.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('equipmentMaintenanceTaskMenuItem_taskId_menuItemId_uidx').on(
      table.taskId,
      table.menuItemId,
    ),
    index('equipmentMaintenanceTaskMenuItem_menuItemId_idx').on(
      table.menuItemId,
    ),
  ],
).enableRLS();

export const equipmentMaintenanceLog = pgTable(
  'equipment_maintenance_log',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => equipmentMaintenanceTask.id, { onDelete: 'cascade' }),
    performedAt: timestamp('performed_at').notNull(),
    performedBy: text('performed_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    note: text('note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('equipmentMaintenanceLog_taskId_performedAt_idx').on(
      table.taskId,
      table.performedAt,
    ),
    index('equipmentMaintenanceLog_performedBy_idx').on(table.performedBy),
  ],
).enableRLS();

export type EquipmentMaintenanceLog =
  typeof equipmentMaintenanceLog.$inferSelect;
