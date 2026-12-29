import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
} from 'drizzle-orm/pg-core';

import { catalogMediaTypeEnum } from './catalog.js';
import { timestamps } from './columns.helpers.js';
import { type LocalizedText } from './enums.js';

export const storePhoto = pgTable(
  'store_photo',
  {
    id: text('id').primaryKey(),
    image: text('image').notNull(),
    mediaType: catalogMediaTypeEnum('media_type').notNull().default('image'),
    mediaUrl: text('media_url'),
    alt: jsonb('alt').notNull().$type<LocalizedText>(),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    check(
      'storePhoto_media_url',
      sql`(${table.mediaType} = 'image') = (${table.mediaUrl} IS NULL)`,
    ),
  ],
).enableRLS();

export type StorePhoto = typeof storePhoto.$inferSelect;
