import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { order } from './orders.js';
import { organization } from './organizations.js';

export const deliveryPlatformEnum = pgEnum('delivery_platform', [
  'UberEats',
  'Foodpanda',
]);
export type DeliveryPlatform = (typeof deliveryPlatformEnum.enumValues)[number];

export const deliveryPlatformStore = pgTable(
  'delivery_platform_store',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    platform: deliveryPlatformEnum('platform').notNull(),
    externalStoreId: text('external_store_id').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(false),
    // 平台抽成占訂單金額的百分比（含稅）；null 是還沒填，報表列為沒有手續費資料
    commissionRate: numeric('commission_rate', { precision: 5, scale: 2 }),
    // 上次成功送到平台的菜單與營業時間；null 是還沒送過或要重送
    menuHash: text('menu_hash'),
    menuSyncedAt: timestamp('menu_synced_at'),
    menuSyncError: text('menu_sync_error'),
    // 平台上目前標成售完的代碼（delivery-platform-codes.ts）
    soldOutCodes: text('sold_out_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.platform] }),
    check(
      'delivery_platform_store_commission_rate',
      sql`${table.commissionRate} BETWEEN 0 AND 100`,
    ),
    unique('delivery_platform_store_externalStoreId_unique').on(
      table.platform,
      table.externalStoreId,
    ),
  ],
).enableRLS();

export type DeliveryPlatformStore = typeof deliveryPlatformStore.$inferSelect;

export const deliveryOrder = pgTable(
  'delivery_order',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => order.id, { onDelete: 'cascade' }),
    platform: deliveryPlatformEnum('platform').notNull(),
    externalOrderId: text('external_order_id').notNull(),
    acceptedAt: timestamp('accepted_at'),
    // 收單當時的抽成，之後改合約不影響舊訂單
    commissionRate: numeric('commission_rate', { precision: 5, scale: 2 }),
    readySentAt: timestamp('ready_sent_at'),
    ...timestamps,
  },
  (table) => [
    unique('delivery_order_externalOrderId_unique').on(
      table.platform,
      table.externalOrderId,
    ),
    index('delivery_order_unsent_createdAt_idx')
      .on(table.createdAt)
      .where(sql`${table.readySentAt} is null`),
  ],
).enableRLS();

export type DeliveryOrder = typeof deliveryOrder.$inferSelect;
