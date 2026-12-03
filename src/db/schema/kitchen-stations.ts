import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';

export const kitchenStation = pgTable(
  'kitchen_station',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isExpediter: boolean('is_expediter').notNull().default(false),
    ...timestamps,
  },
  (table) => [
    index('kitchenStation_organizationId_idx').on(table.organizationId),
    uniqueIndex('kitchenStation_organizationId_name_idx').on(
      table.organizationId,
      table.name,
    ),
  ],
);

export type KitchenStation = typeof kitchenStation.$inferSelect;
