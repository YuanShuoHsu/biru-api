import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { catalogMediaTypeEnum } from './catalog.js';
import { timestamps } from './columns.helpers.js';
import type { LocalizedText } from './enums.js';

export const banner = pgTable(
  'banner',
  {
    id: text('id').primaryKey(),
    image: text('image').notNull(),
    mediaType: catalogMediaTypeEnum('media_type').notNull().default('image'),
    mediaUrl: text('media_url'),
    alt: jsonb('alt').$type<LocalizedText>(),
    url: text('url'),
    isActive: boolean('is_active').notNull().default(true),
    startsAt: timestamp('starts_at'),
    endsAt: timestamp('ends_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    check(
      'banner_media_url',
      sql`(${table.mediaType} = 'image') = (${table.mediaUrl} IS NULL)`,
    ),
  ],
).enableRLS();

export type Banner = typeof banner.$inferSelect;
