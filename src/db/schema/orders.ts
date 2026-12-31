import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { attendanceEmployee } from './attendance.js';
import { timestamps } from './columns.helpers.js';
import { coupon } from './coupons.js';
import { customerMilestone } from './customer-serials.js';
import {
  cupSealEnum,
  languagesEnum,
  servingTemperatureLevelEnum,
  staffBenefitEnum,
  sweetnessLevelEnum,
  type CupSeal,
  type CupSize,
  type ServingTemperatureLevel,
  type SweetnessLevel,
} from './enums.js';
import { invoice } from './invoices.js';
import { organization } from './organizations.js';
import { prepaidPlan, prepaidPurchase } from './prepaid-plans.js';
import type { SharedCartAvatar } from './shared-carts.js';
import { tabletDevice } from './tablets.js';
import { user } from './users.js';

// counter＝現場外帶、pickup＝線上外帶；kiosk 是收現金的機台不是點餐模式，故不在此列
export const orderModeEnum = pgEnum('order_mode', [
  'counter',
  'dineIn',
  'driveThru',
  'pickup',
]);
export type OrderMode = (typeof orderModeEnum.enumValues)[number];

// https://schema.org/PaymentMethod
export const paymentMethodEnum = pgEnum('order_payment_method', [
  'ApplePay',
  'Cash',
  'Credit',
  'iPASS',
  'Jkopay',
  'TWQR',
  'WeiXin',
  'UberEats',
  'Foodpanda',
]);
export type PaymentMethod = (typeof paymentMethodEnum.enumValues)[number];

// 客人結帳時能選的付款方式；其餘由外送平台代收，只有平台進來的訂單會用
export const CHECKOUT_PAYMENT_METHODS = [
  'ApplePay',
  'Cash',
  'Credit',
  'iPASS',
  'Jkopay',
  'TWQR',
  'WeiXin',
] as const satisfies PaymentMethod[];
export type CheckoutPaymentMethod = (typeof CHECKOUT_PAYMENT_METHODS)[number];

export const isCheckoutPaymentMethod = (
  paymentMethod: PaymentMethod,
): paymentMethod is CheckoutPaymentMethod =>
  (CHECKOUT_PAYMENT_METHODS as readonly PaymentMethod[]).includes(
    paymentMethod,
  );

// https://schema.org/OrderStatus
export const ORDER_FLOW_STATUSES = [
  'OrderPaymentDue',
  'OrderProcessing',
  'OrderPickupAvailable',
  'OrderDelivered',
] as const;
export const ORDER_TERMINAL_STATUSES = [
  'OrderCancelled',
  'OrderProblem',
  'OrderReturned',
] as const;
export const ORDER_ENDED_STATUSES = [
  'OrderDelivered',
  ...ORDER_TERMINAL_STATUSES,
] as const;
export const orderStatusEnum = pgEnum('order_status', [
  ...ORDER_FLOW_STATUSES,
  ...ORDER_TERMINAL_STATUSES,
]);
export type OrderStatus = (typeof orderStatusEnum.enumValues)[number];
export type OrderFlowStatus = (typeof ORDER_FLOW_STATUSES)[number];

// https://schema.org/customer
export interface OrderCustomerSnapshot {
  email?: string | null;
  name: string;
  remark?: string | null;
  telephone?: string | null;
}

export interface OrderItemModifierSnapshot {
  modifierGroupId: string;
  modifierGroupName: string;
  modifierId: string;
  modifierName: string;
  priceAdjustment: string | null;
  customerProvidedCup?: boolean;
  cupSize?: CupSize;
  cupSeal?: CupSeal;
}

export interface OrderItemAddOnSnapshot {
  menuItemId: string;
  // 目錄上的品項 id；改讀目錄前的舊快照沒有此欄
  catalogItemId?: string;
  menuItemName: string;
  unitPrice: string;
  modifiers: OrderItemModifierSnapshot[];
  // 舊快照沒有此欄
  servingTemperatureLevel?: ServingTemperatureLevel | null;
  sweetnessLevel?: SweetnessLevel | null;
  cupSeal?: CupSeal;
  // 套餐選項才有以下三欄；unitPrice 是加價加上 modifiers 的實收金額，不能再加一次 modifiers
  comboGroupId?: string;
  comboGroupName?: string;
  listPrice?: string;
}

export interface OrderItemPromotionSnapshot {
  promotionId: string;
  promotionName: string;
  // 折到的是這行的品項或它的某個加購
  menuItemId: string;
  // 每份比沒有這個促銷時少收的金額，已從 unit_price 與加購的 unitPrice 扣掉
  discount: string;
}

// https://schema.org/Order
export const order = pgTable(
  'order',
  {
    id: text('id').primaryKey(),
    confirmationNumber: text('confirmation_number').unique(),
    customer: jsonb('customer').$type<OrderCustomerSnapshot>().notNull(),
    locale: languagesEnum('locale'),
    discount: numeric('discount', { precision: 10, scale: 2 }),
    discountCode: text('discount_code'),
    couponId: text('coupon_id').references((): AnyPgColumn => coupon.id, {
      onDelete: 'set null',
    }),
    discountCurrency: text('discount_currency').default('TWD'),
    // 已含在 discount 內
    ownCupDiscount: numeric('own_cup_discount', { precision: 10, scale: 2 }),
    mode: orderModeEnum('mode').notNull(),
    orderDate: timestamp('order_date').defaultNow().notNull(),
    orderNumber: text('order_number').notNull(),
    orderStatus: orderStatusEnum('order_status')
      .notNull()
      .default('OrderPaymentDue'),
    paymentDate: timestamp('payment_date'),
    paymentDueDate: timestamp('payment_due_date'),
    paymentMethod: paymentMethodEnum('payment_method').notNull(),
    paymentMethodId: text('payment_method_id'),
    // https://schema.org/seller
    sellerId: text('seller_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    subtotal: numeric('subtotal', { precision: 10, scale: 2 }).notNull(),
    total: numeric('total', { precision: 10, scale: 2 })
      .notNull()
      .generatedAlwaysAs(sql`"subtotal" - coalesce("discount", 0)`),
    // 付費券照售價計的金額，不在 total 內；退款歸還券後不改
    prepaidValue: numeric('prepaid_value', { precision: 10, scale: 2 })
      .notNull()
      .default('0'),
    amountPerPoint: numeric('amount_per_point', { precision: 10, scale: 2 }),
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    heldOfferStock: jsonb('held_offer_stock').$type<Record<string, number>>(),
    heldModifierStock: jsonb('held_modifier_stock').$type<
      Record<string, number>
    >(),
    partySize: integer('party_size'),
    pickupTime: timestamp('pickup_time'),
    readyAt: timestamp('ready_at'),
    fireAt: timestamp('fire_at'),
    firedAt: timestamp('fired_at'),
    preparedItems: jsonb('prepared_items').$type<Record<string, string[]>>(),
    tableNumber: integer('table_number'),
    merchantTradeNo: text('merchant_trade_no'),
    tradeNo: text('trade_no'),
    authorizationNo: text('authorization_no'),
    reconciledAt: timestamp('reconciled_at'),
    paymentExpiredAt: timestamp('payment_expired_at'),
    pointsSettledAt: timestamp('points_settled_at'),
    unattendedNotifiedAt: timestamp('unattended_notified_at'),
    // 不設外鍵：共享單閒置兩小時就刪除，之後仍要靠這個 id 認出同一群組的各輪訂單
    sharedCartId: text('shared_cart_id'),
    sharedCartParticipantId: text('shared_cart_participant_id'),
    prepaidPlanId: text('prepaid_plan_id').references(
      (): AnyPgColumn => prepaidPlan.id,
      { onDelete: 'restrict' },
    ),
    tabletDeviceId: text('tablet_device_id').references(() => tabletDevice.id, {
      onDelete: 'restrict',
    }),
    staffEmployeeId: text('staff_employee_id').references(
      (): AnyPgColumn => attendanceEmployee.id,
      { onDelete: 'restrict' },
    ),
    isTrial: boolean('is_trial').notNull().default(false),
    // https://schema.org/customer
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    index('order_sellerId_createdAt_idx').on(table.sellerId, table.createdAt),
    index('order_sellerId_total_idx').on(table.sellerId, table.total),
    index('order_orderNumber_idx').on(table.orderNumber),
    index('order_userId_createdAt_idx').on(table.userId, table.createdAt),
    index('order_couponId_userId_idx').on(table.couponId, table.userId),
    index('order_sellerId_salesAt_idx').on(
      table.sellerId,
      sql`COALESCE(${table.paymentDate}, ${table.orderDate})`,
    ),
    index('order_sellerId_pickupAt_idx').on(
      table.sellerId,
      sql`COALESCE(${table.pickupTime}, ${table.createdAt})`,
    ),
    index('order_sellerId_readyAt_idx').on(table.sellerId, table.readyAt),
    index('order_sharedCartId_idx').on(table.sharedCartId),
    index('order_prepaidPlanId_idx')
      .on(table.prepaidPlanId)
      .where(sql`${table.prepaidPlanId} is not null`),
    index('order_tabletDeviceId_idx').on(table.tabletDeviceId),
    index('order_staffEmployeeId_idx')
      .on(table.staffEmployeeId)
      .where(sql`${table.staffEmployeeId} is not null`),
    index('order_sellerId_pointsUnsettled_idx')
      .on(table.sellerId)
      .where(
        sql`${table.pointsSettledAt} is null and ${table.paymentDate} is not null and ${table.userId} is not null`,
      ),
    index('order_paymentDue_createdAt_idx')
      .on(table.createdAt)
      .where(sql`${table.orderStatus} = 'OrderPaymentDue'`),
    index('order_unattended_paymentDate_idx')
      .on(table.paymentDate)
      .where(
        sql`${table.orderStatus} = 'OrderProcessing' and ${table.unattendedNotifiedAt} is null`,
      ),
    index('order_unfired_fireAt_idx')
      .on(table.fireAt)
      .where(
        sql`${table.orderStatus} = 'OrderProcessing' and ${table.firedAt} is null`,
      ),
    index('order_problem_createdAt_idx')
      .on(table.createdAt)
      .where(
        sql`${table.orderStatus} = 'OrderProblem' and ${table.reconciledAt} is null`,
      ),
    uniqueIndex('order_sellerId_idempotencyKey_unique').on(
      table.sellerId,
      table.idempotencyKey,
    ),
  ],
).enableRLS();

export type Order = typeof order.$inferSelect;

// https://schema.org/OrderItem
export const orderItem = pgTable(
  'order_item',
  {
    id: text('id').primaryKey(),
    addOns: jsonb('add_ons').$type<OrderItemAddOnSnapshot[]>(),
    discount: numeric('discount', { precision: 10, scale: 2 }),
    menuItemId: text('menu_item_id').notNull(),
    catalogItemId: text('catalog_item_id'),
    menuItemName: text('menu_item_name').notNull(),
    modifiers: jsonb('modifiers').$type<OrderItemModifierSnapshot[]>(),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'cascade' }),
    orderQuantity: integer('order_quantity').notNull(),
    servingTemperatureLevel: servingTemperatureLevelEnum(
      'serving_temperature_level',
    ),
    // 可調時為客人所選、固定時為品項設定的等級；不適用為 null
    sweetnessLevel: sweetnessLevelEnum('sweetness_level'),
    cupSeal: cupSealEnum('cup_seal'),
    // https://schema.org/priceCurrency
    priceCurrency: text('price_currency').default('TWD'),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
    // 用預購券抵掉的品項單價；unit_price 只剩加價的部分
    prepaidUnitPrice: numeric('prepaid_unit_price', {
      precision: 10,
      scale: 2,
    }),
    promotions: jsonb('promotions').$type<OrderItemPromotionSnapshot[]>(),
    staffBenefit: staffBenefitEnum('staff_benefit'),
    // 用員工免費額度抵掉的每份時價；unit_price 只剩加價的部分
    staffBenefitUnitPrice: numeric('staff_benefit_unit_price', {
      precision: 10,
      scale: 2,
    }),
    // discount 之中由合作對象招待券抵掉的金額
    treatDiscount: numeric('treat_discount', { precision: 10, scale: 2 }),
    participantAvatar: text('participant_avatar').$type<SharedCartAvatar>(),
    participantNickname: text('participant_nickname'),
    ...timestamps,
  },
  (table) => [
    index('orderItem_orderId_idx').on(table.orderId),
    check(
      'order_item_staff_benefit_complete',
      sql`(${table.staffBenefit} is null) = (${table.staffBenefitUnitPrice} is null)`,
    ),
  ],
).enableRLS();

export type OrderItem = typeof orderItem.$inferSelect;

export const orderRelations = relations(order, ({ one, many }) => ({
  seller: one(organization, {
    fields: [order.sellerId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [order.userId],
    references: [user.id],
  }),
  prepaidPlan: one(prepaidPlan, {
    fields: [order.prepaidPlanId],
    references: [prepaidPlan.id],
  }),
  prepaidPurchase: one(prepaidPurchase),
  customerMilestones: many(customerMilestone),
  invoices: many(invoice),
  items: many(orderItem),
}));

export const orderItemRelations = relations(orderItem, ({ one }) => ({
  order: one(order, {
    fields: [orderItem.orderId],
    references: [order.id],
  }),
}));
