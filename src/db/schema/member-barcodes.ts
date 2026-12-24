import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import type { MemberGrantCart } from '../../tablets/member-grant-cart.js';

import { timestamps } from './columns.helpers.js';
import { tabletDevice } from './tablets.js';
import { user } from './users.js';

export const memberBarcode = pgTable('member_barcode', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  ...timestamps,
}).enableRLS();

export const memberBarcodeRedemption = pgTable(
  'member_barcode_redemption',
  {
    nonce: text('nonce').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    tabletDeviceId: text('tablet_device_id')
      .notNull()
      .references(() => tabletDevice.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    index('memberBarcodeRedemption_userId_idx').on(table.userId),
    index('memberBarcodeRedemption_tabletDeviceId_idx').on(
      table.tabletDeviceId,
    ),
    index('memberBarcodeRedemption_createdAt_idx').on(table.createdAt),
  ],
).enableRLS();

export const tabletMemberGrant = pgTable(
  'tablet_member_grant',
  {
    id: text('id').primaryKey(),
    tabletDeviceId: text('tablet_device_id')
      .notNull()
      .references(() => tabletDevice.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    cartHash: text('cart_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    ...timestamps,
  },
  (table) => [
    index('tabletMemberGrant_tabletDeviceId_idx').on(table.tabletDeviceId),
    index('tabletMemberGrant_userId_idx').on(table.userId),
  ],
).enableRLS();

export const tabletMemberApproval = pgTable(
  'tablet_member_approval',
  {
    id: text('id').primaryKey(),
    tabletDeviceId: text('tablet_device_id')
      .notNull()
      .references(() => tabletDevice.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    cart: jsonb('cart').$type<MemberGrantCart>().notNull(),
    couponCode: text('coupon_code'),
    memberGrantId: text('member_grant_id').references(
      () => tabletMemberGrant.id,
      { onDelete: 'cascade' },
    ),
    expiresAt: timestamp('expires_at').notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('tabletMemberApproval_tokenHash_idx').on(table.tokenHash),
    index('tabletMemberApproval_tabletDeviceId_idx').on(table.tabletDeviceId),
    index('tabletMemberApproval_memberGrantId_idx').on(table.memberGrantId),
  ],
).enableRLS();
