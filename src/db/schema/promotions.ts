import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { couponDiscountTypeEnum } from './coupons.js';
import type { LocalizedText } from './enums.js';

export const promotion = pgTable(
  'promotion',
  {
    id: text('id').primaryKey(),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    discountType: couponDiscountTypeEnum('discount_type').notNull(),
    discountValue: numeric('discount_value', {
      precision: 10,
      scale: 2,
    }).notNull(),
    // 定額折抵的幣別，由適用門市決定；百分比折扣不看它
    discountCurrency: text('discount_currency').notNull().default('TWD'),
    isMemberOnly: boolean('is_member_only').notNull().default(false),
    // 適用店家；null = 全部店家
    applicableOrganizationIds: text('applicable_organization_ids').array(),
    catalogItemIds: text('catalog_item_ids').array().notNull(),
    catalogSectionIds: text('catalog_section_ids').array().notNull(),
    // 每週重複的時段；null = 不限時段
    availableHours: text('available_hours'),
    validFrom: timestamp('valid_from'),
    validThrough: timestamp('valid_through'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (table) => [
    check('promotion_discount_value', sql`${table.discountValue} > 0`),
    check(
      'promotion_discount_percentage',
      sql`${table.discountType} <> 'percentage' OR ${table.discountValue} <= 100`,
    ),
  ],
).enableRLS();

export type Promotion = typeof promotion.$inferSelect;
