// https://schema.org/Product
// https://schema.org/Offer
// https://schema.org/Organization
// https://schema.org/Recipe
// https://schema.org/HowToSupply

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  type AnyPgColumn,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import {
  allergenEnum,
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureEnum,
  type LocalizedText,
} from './enums.js';
import { menuItem, modifier } from './menus.js';
import { order } from './orders.js';
import { organization } from './organizations.js';
import { user } from './users.js';

// UN/CEFACT 代碼，對應 https://schema.org/QuantitativeValue unitCode
export const unitCodeEnum = pgEnum('unit_code', [
  'GRM',
  'KGM',
  'LTR',
  'MLT',
  'H87',
]);
export type UnitCode = (typeof unitCodeEnum.enumValues)[number];

export const LABELED_ANIMALS = ['pork', 'beef'] as const;
export type LabeledAnimal = (typeof LABELED_ANIMALS)[number];
// ISO 3166-1 alpha-2，以屠宰地（國）為準
export type AnimalOrigins = Partial<Record<LabeledAnimal, string[]>>;

export const wasteReasonEnum = pgEnum('waste_reason', [
  'expired',
  'spilled',
  'madeWrong',
  'damaged',
  'unsafe',
  'other',
]);
export type WasteReason = (typeof wasteReasonEnum.enumValues)[number];

export const purchaseOrderStatusEnum = pgEnum('purchase_order_status', [
  'draft',
  'submitted',
  'partiallyReceived',
  'received',
  'cancelled',
]);
export type PurchaseOrderStatus =
  (typeof purchaseOrderStatusEnum.enumValues)[number];

export const purchaseOrderSourceEnum = pgEnum('purchase_order_source', [
  'manual',
  'auto',
]);
export type PurchaseOrderSource =
  (typeof purchaseOrderSourceEnum.enumValues)[number];

export const paymentTermsEnum = pgEnum('payment_terms', [
  'onDelivery',
  'netDays',
  'monthEnd',
]);
export type PaymentTerms = (typeof paymentTermsEnum.enumValues)[number];

export const supplierPaymentMethodEnum = pgEnum('supplier_payment_method', [
  'bankTransfer',
  'cash',
  'check',
  'creditCard',
  'other',
]);
export type SupplierPaymentMethod =
  (typeof supplierPaymentMethodEnum.enumValues)[number];

export const inventoryTransferStatusEnum = pgEnum('inventory_transfer_status', [
  'inTransit',
  'received',
  'cancelled',
]);
export type InventoryTransferStatus =
  (typeof inventoryTransferStatusEnum.enumValues)[number];

export const transferShortageReasonEnum = pgEnum('transfer_shortage_reason', [
  'notSent',
  'damaged',
]);
export type TransferShortageReason =
  (typeof transferShortageReasonEnum.enumValues)[number];

// https://schema.org/Organization
export const supplier = pgTable(
  'supplier',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email'),
    leadDays: integer('lead_days'),
    note: text('note'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    paymentTermDays: integer('payment_term_days'),
    paymentTerms: paymentTermsEnum('payment_terms'),
    taxId: text('tax_id'),
    telephone: text('telephone'),
    uniformInvoice: boolean('uniform_invoice').notNull().default(false),
    url: text('url'),
    ...timestamps,
  },
  (table) => [
    index('supplier_organizationId_idx').on(table.organizationId),
    check(
      'supplier_paymentTermDays_check',
      sql`${table.paymentTermDays} >= 0 and (${table.paymentTerms} is null or ${table.paymentTerms} = 'onDelivery' or ${table.paymentTermDays} is not null)`,
    ),
  ],
).enableRLS();

export type Supplier = typeof supplier.$inferSelect;

// https://schema.org/Product
export const ingredient = pgTable(
  'ingredient',
  {
    id: text('id').primaryKey(),
    allergens: allergenEnum('allergens').array().notNull().default([]),
    animalOrigins: jsonb('animal_origins').$type<AnimalOrigins>(),
    brand: text('brand'),
    containsEgg: boolean('contains_egg').notNull().default(false),
    containsFivePungent: boolean('contains_five_pungent')
      .notNull()
      .default(false),
    containsMeat: boolean('contains_meat').notNull().default(false),
    containsMilk: boolean('contains_milk').notNull().default(false),
    // https://schema.org/Offer 的採購規格；一個食材一組包裝與報價
    eligibleQuantity: numeric('eligible_quantity', {
      precision: 12,
      scale: 3,
    }),
    eligibleQuantityUnitCode: unitCodeEnum('eligible_quantity_unit_code'),
    geneticallyModified: boolean('genetically_modified')
      .notNull()
      .default(false),
    image: text('image'),
    // https://schema.org/SomeProducts inventoryLevel
    inventoryLevel: numeric('inventory_level', { precision: 12, scale: 3 })
      .notNull()
      .default('0'),
    inventoryLevelUnitText: text('inventory_level_unit_text'),
    // 標示欄位的預設值與「都不含」相同，沒確認過就不能據以標示素食或不含過敏原
    labelsConfirmed: boolean('labels_confirmed').notNull().default(false),
    lowStockThreshold: numeric('low_stock_threshold', {
      precision: 12,
      scale: 3,
    }),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    note: text('note'),
    openedShelfLifeDays: integer('opened_shelf_life_days'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    pieceUnitText: jsonb('piece_unit_text').$type<LocalizedText>(),
    pieceWeight: numeric('piece_weight', { precision: 12, scale: 3 }),
    price: numeric('price', { precision: 10, scale: 2 }),
    // https://orm.drizzle.team/docs/indexes-constraints#foreign-key
    recipeId: text('recipe_id').references((): AnyPgColumn => recipe.id, {
      onDelete: 'no action',
    }),
    shelfLifeDays: integer('shelf_life_days'),
    sortOrder: integer('sort_order').notNull().default(0),
    supplierId: text('supplier_id').references(() => supplier.id, {
      onDelete: 'set null',
    }),
    unitCode: unitCodeEnum('unit_code').notNull(),
    unlimitedStock: boolean('unlimited_stock').notNull().default(false),
    url: text('url'),
    ...timestamps,
  },
  (table) => [
    index('ingredient_organizationId_idx').on(table.organizationId),
    index('ingredient_recipeId_idx').on(table.recipeId),
    index('ingredient_supplierId_idx').on(table.supplierId),
    check('ingredient_shelfLifeDays_check', sql`${table.shelfLifeDays} > 0`),
    check(
      'ingredient_openedShelfLifeDays_check',
      sql`${table.openedShelfLifeDays} > 0`,
    ),
    check(
      'ingredient_piece_check',
      sql`(${table.pieceWeight} is null) = (${table.pieceUnitText} is null)`,
    ),
    check('ingredient_pieceWeight_check', sql`${table.pieceWeight} > 0`),
  ],
).enableRLS();

export type Ingredient = typeof ingredient.$inferSelect;

export const ingredientPriceHistory = pgTable(
  'ingredient_price_history',
  {
    id: text('id').primaryKey(),
    ingredientId: text('ingredient_id')
      .notNull()
      .references(() => ingredient.id, { onDelete: 'cascade' }),
    price: numeric('price', { precision: 10, scale: 2 }).notNull(),
    eligibleQuantity: numeric('eligible_quantity', {
      precision: 12,
      scale: 3,
    }).notNull(),
    eligibleQuantityUnitCode: unitCodeEnum(
      'eligible_quantity_unit_code',
    ).notNull(),
    supplierId: text('supplier_id').references(() => supplier.id, {
      onDelete: 'set null',
    }),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('ingredientPriceHistory_ingredientId_createdAt_idx').on(
      table.ingredientId,
      table.createdAt,
    ),
    index('ingredientPriceHistory_createdBy_idx').on(table.createdBy),
    index('ingredientPriceHistory_supplierId_idx').on(table.supplierId),
  ],
).enableRLS();

export const inventoryReceipt = pgTable(
  'inventory_receipt',
  {
    id: text('id').primaryKey(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    note: text('note'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    purchaseOrderId: text('purchase_order_id').references(
      () => purchaseOrder.id,
      { onDelete: 'set null' },
    ),
    receivedAt: timestamp('received_at').notNull(),
    supplierBillId: text('supplier_bill_id').references(() => supplierBill.id, {
      onDelete: 'set null',
    }),
    supplierId: text('supplier_id').references(() => supplier.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('inventoryReceipt_organizationId_idempotencyKey_uidx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index('inventoryReceipt_createdBy_idx').on(table.createdBy),
    index('inventoryReceipt_purchaseOrderId_idx').on(table.purchaseOrderId),
    index('inventoryReceipt_supplierBillId_idx').on(table.supplierBillId),
    index('inventoryReceipt_supplierId_idx').on(table.supplierId),
  ],
).enableRLS();

export type InventoryReceipt = typeof inventoryReceipt.$inferSelect;

export const supplierBill = pgTable(
  'supplier_bill',
  {
    id: text('id').primaryKey(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    dueNotifiedAt: timestamp('due_notified_at'),
    dueOn: date('due_on').notNull(),
    filingPeriod: text('filing_period'),
    inputTaxDeductible: boolean('input_tax_deductible')
      .notNull()
      .default(false),
    invoiceDate: date('invoice_date'),
    invoiceNumber: text('invoice_number'),
    note: text('note'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    overdueNotifiedAt: timestamp('overdue_notified_at'),
    paidOn: date('paid_on'),
    paymentMethod: supplierPaymentMethodEnum('payment_method'),
    // https://orm.drizzle.team/docs/indexes-constraints#foreign-key
    supplierId: text('supplier_id')
      .notNull()
      .references(() => supplier.id, { onDelete: 'no action' }),
    taxAmount: numeric('tax_amount', { precision: 10, scale: 2 }).notNull(),
    totalAmount: numeric('total_amount', { precision: 10, scale: 2 }).notNull(),
    untaxedAmount: numeric('untaxed_amount', {
      precision: 10,
      scale: 2,
    }).notNull(),
    ...timestamps,
  },
  (table) => [
    index('supplierBill_createdBy_idx').on(table.createdBy),
    index('supplierBill_organizationId_filingPeriod_idx').on(
      table.organizationId,
      table.filingPeriod,
    ),
    index('supplierBill_supplierId_idx').on(table.supplierId),
    index('supplierBill_unpaid_dueOn_idx')
      .on(table.dueOn)
      .where(sql`"paid_on" is null`),
    uniqueIndex('supplierBill_supplier_invoiceNumber_year_uidx').on(
      table.organizationId,
      table.supplierId,
      table.invoiceNumber,
      sql`(extract(year from "invoice_date"))`,
    ),
    check(
      'supplierBill_amount_check',
      sql`${table.untaxedAmount} >= 0 and ${table.taxAmount} >= 0 and ${table.totalAmount} > 0 and ${table.totalAmount} = ${table.untaxedAmount} + ${table.taxAmount}`,
    ),
    check(
      'supplierBill_invoice_check',
      sql`num_nulls(${table.invoiceNumber}, ${table.invoiceDate}, ${table.filingPeriod}) in (0, 3) and (${table.invoiceNumber} is not null or not ${table.inputTaxDeductible})`,
    ),
    check(
      'supplierBill_payment_check',
      sql`(${table.paidOn} is null) = (${table.paymentMethod} is null)`,
    ),
  ],
).enableRLS();

export type SupplierBill = typeof supplierBill.$inferSelect;

export const purchaseOrder = pgTable(
  'purchase_order',
  {
    id: text('id').primaryKey(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    note: text('note'),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    source: purchaseOrderSourceEnum('source').notNull().default('manual'),
    status: purchaseOrderStatusEnum('status').notNull().default('draft'),
    submittedAt: timestamp('submitted_at'),
    supplierId: text('supplier_id').references(() => supplier.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    index('purchaseOrder_organizationId_createdAt_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('purchaseOrder_createdBy_idx').on(table.createdBy),
    index('purchaseOrder_supplierId_idx').on(table.supplierId),
  ],
).enableRLS();

export const purchaseOrderItem = pgTable(
  'purchase_order_item',
  {
    id: text('id').primaryKey(),
    eligibleQuantity: numeric('eligible_quantity', {
      precision: 12,
      scale: 3,
    }).notNull(),
    eligibleQuantityUnitCode: unitCodeEnum(
      'eligible_quantity_unit_code',
    ).notNull(),
    ingredientId: text('ingredient_id')
      .notNull()
      .references(() => ingredient.id, { onDelete: 'cascade' }),
    purchaseOrderId: text('purchase_order_id')
      .notNull()
      .references(() => purchaseOrder.id, { onDelete: 'cascade' }),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }),
    ...timestamps,
  },
  (table) => [
    index('purchaseOrderItem_ingredientId_idx').on(table.ingredientId),
    uniqueIndex('purchaseOrderItem_purchaseOrderId_ingredientId_uidx').on(
      table.purchaseOrderId,
      table.ingredientId,
    ),
  ],
).enableRLS();

export const inventoryTransfer = pgTable(
  'inventory_transfer',
  {
    id: text('id').primaryKey(),
    cancelledAt: timestamp('cancelled_at'),
    cancelledBy: text('cancelled_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    fromOrganizationId: text('from_organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    note: text('note'),
    receivedAt: timestamp('received_at'),
    receivedBy: text('received_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    receivedNote: text('received_note'),
    sentAt: timestamp('sent_at').notNull(),
    sentBy: text('sent_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    status: inventoryTransferStatusEnum('status')
      .notNull()
      .default('inTransit'),
    toOrganizationId: text('to_organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    ...timestamps,
  },
  (table) => [
    index('inventoryTransfer_cancelledBy_idx').on(table.cancelledBy),
    uniqueIndex('inventoryTransfer_fromOrganizationId_idempotencyKey_uidx').on(
      table.fromOrganizationId,
      table.idempotencyKey,
    ),
    index('inventoryTransfer_receivedBy_idx').on(table.receivedBy),
    index('inventoryTransfer_sentBy_idx').on(table.sentBy),
    index('inventoryTransfer_toOrganizationId_idx').on(table.toOrganizationId),
    check(
      'inventoryTransfer_organizations_check',
      sql`${table.fromOrganizationId} <> ${table.toOrganizationId}`,
    ),
    check(
      'inventoryTransfer_status_check',
      sql`(${table.receivedAt} is not null) = (${table.status} = 'received') and (${table.cancelledAt} is not null) = (${table.status} = 'cancelled')`,
    ),
  ],
).enableRLS();

export type InventoryTransfer = typeof inventoryTransfer.$inferSelect;

export const inventoryTransferItem = pgTable(
  'inventory_transfer_item',
  {
    id: text('id').primaryKey(),
    cost: numeric('cost', { precision: 12, scale: 2 }),
    ingredientId: text('ingredient_id').references(() => ingredient.id, {
      onDelete: 'set null',
    }),
    ingredientName: jsonb('ingredient_name').notNull().$type<LocalizedText>(),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    receivedIngredientId: text('received_ingredient_id').references(
      () => ingredient.id,
      { onDelete: 'set null' },
    ),
    receivedQuantity: numeric('received_quantity', { precision: 12, scale: 3 }),
    shortageReason: transferShortageReasonEnum('shortage_reason'),
    sortOrder: integer('sort_order').notNull().default(0),
    transferId: text('transfer_id')
      .notNull()
      .references(() => inventoryTransfer.id, { onDelete: 'cascade' }),
    unitCode: unitCodeEnum('unit_code').notNull(),
    ...timestamps,
  },
  (table) => [
    index('inventoryTransferItem_ingredientId_idx').on(table.ingredientId),
    index('inventoryTransferItem_receivedIngredientId_idx').on(
      table.receivedIngredientId,
    ),
    index('inventoryTransferItem_transferId_idx').on(table.transferId),
    check(
      'inventoryTransferItem_quantity_check',
      sql`${table.quantity} > 0 and ${table.receivedQuantity} between 0 and ${table.quantity}`,
    ),
    check(
      'inventoryTransferItem_shortage_check',
      sql`(${table.shortageReason} is not null) = coalesce(${table.receivedQuantity} < ${table.quantity}, false)`,
    ),
  ],
).enableRLS();

export type InventoryTransferItem = typeof inventoryTransferItem.$inferSelect;

export const inventoryTransaction = pgTable(
  'inventory_transaction',
  {
    id: text('id').primaryKey(),
    createdBy: text('created_by'),
    productionBatchId: text('production_batch_id'),
    ingredientId: text('ingredient_id')
      .notNull()
      .references(() => ingredient.id, { onDelete: 'cascade' }),
    lotHold: boolean('lot_hold').notNull().default(false),
    note: text('note'),
    openingStock: boolean('opening_stock').notNull().default(false),
    orderId: text('order_id').references(() => order.id, {
      onDelete: 'set null',
    }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    receiptId: text('receipt_id').references(() => inventoryReceipt.id),
    supplierLotNumber: text('supplier_lot_number'),
    transferItemId: text('transfer_item_id').references(
      () => inventoryTransferItem.id,
    ),
    unitCost: numeric('unit_cost', { precision: 16, scale: 6 }),
    wasteBatchId: text('waste_batch_id'),
    wasteMenuItemId: text('waste_menu_item_id').references(() => menuItem.id, {
      onDelete: 'set null',
    }),
    wasteReason: wasteReasonEnum('waste_reason'),
    wasteServings: integer('waste_servings'),
    createdAt: timestamp('created_at')
      .default(sql`clock_timestamp()`)
      .notNull(),
    updatedAt: timestamps.updatedAt,
  },
  (table) => [
    index('inventoryTransaction_ingredientId_idx').on(table.ingredientId),
    index('inventoryTransaction_organizationId_createdAt_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('inventoryTransaction_orderId_idx').on(table.orderId),
    index('inventoryTransaction_receiptId_idx').on(table.receiptId),
    index('inventoryTransaction_transferItemId_idx').on(table.transferItemId),
    index('inventoryTransaction_wasteMenuItemId_idx').on(table.wasteMenuItemId),
  ],
).enableRLS();

export type InventoryTransaction = typeof inventoryTransaction.$inferSelect;

/** 已處理的報廢與製作一批，擋住沒收到回應後的重複送出 */
export const inventorySubmission = pgTable(
  'inventory_submission',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    idempotencyFingerprint: text('idempotency_fingerprint').notNull(),
    response: jsonb('response'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.idempotencyKey] }),
  ],
).enableRLS();

export const inventoryLot = pgTable(
  'inventory_lot',
  {
    id: text('id').primaryKey(),
    expiresOn: date('expires_on'),
    heldAt: timestamp('held_at'),
    heldBy: text('held_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    heldQuantity: numeric('held_quantity', { precision: 12, scale: 3 }),
    holdReason: text('hold_reason'),
    ingredientId: text('ingredient_id')
      .notNull()
      .references(() => ingredient.id, { onDelete: 'cascade' }),
    openedAt: timestamp('opened_at'),
    openedBy: text('opened_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    productionBatchId: text('production_batch_id'),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    receiptId: text('receipt_id').references(() => inventoryReceipt.id),
    remaining: numeric('remaining', { precision: 12, scale: 3 }).notNull(),
    transactionId: text('transaction_id').references(
      () => inventoryTransaction.id,
      { onDelete: 'cascade' },
    ),
    unitCost: numeric('unit_cost', { precision: 16, scale: 6 }),
    createdAt: timestamp('created_at')
      .default(sql`clock_timestamp()`)
      .notNull(),
    updatedAt: timestamps.updatedAt,
  },
  (table) => [
    index('inventoryLot_ingredientId_expiresOn_createdAt_idx')
      .on(table.ingredientId, table.expiresOn, table.createdAt)
      .where(sql`"remaining" > 0`),
    index('inventoryLot_heldBy_idx').on(table.heldBy),
    index('inventoryLot_openedBy_idx').on(table.openedBy),
    index('inventoryLot_organizationId_idx').on(table.organizationId),
    index('inventoryLot_receiptId_idx').on(table.receiptId),
    index('inventoryLot_transactionId_idx').on(table.transactionId),
    check('inventoryLot_remaining_check', sql`${table.remaining} >= 0`),
    check(
      'inventoryLot_held_check',
      sql`(${table.heldAt} is null) = (${table.heldQuantity} is null)`,
    ),
  ],
).enableRLS();

export const inventoryLotAllocation = pgTable(
  'inventory_lot_allocation',
  {
    id: text('id').primaryKey(),
    lotId: text('lot_id')
      .notNull()
      .references(() => inventoryLot.id, { onDelete: 'cascade' }),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    transactionId: text('transaction_id')
      .notNull()
      .references(() => inventoryTransaction.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    index('inventoryLotAllocation_lotId_idx').on(table.lotId),
    index('inventoryLotAllocation_transactionId_idx').on(table.transactionId),
    check('inventoryLotAllocation_quantity_check', sql`${table.quantity} <> 0`),
  ],
).enableRLS();

export const ingredientIncident = pgTable(
  'ingredient_incident',
  {
    id: text('id').primaryKey(),
    action: text('action'),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    discoveredAt: timestamp('discovered_at').notNull(),
    ingredientName: jsonb('ingredient_name').$type<LocalizedText>(),
    lotId: text('lot_id').references(() => inventoryLot.id, {
      onDelete: 'set null',
    }),
    orderId: text('order_id').references(() => order.id, {
      onDelete: 'set null',
    }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    resolvedAt: timestamp('resolved_at'),
    resolvedBy: text('resolved_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    supplierLotNumber: text('supplier_lot_number'),
    ...timestamps,
  },
  (table) => [
    index('ingredientIncident_createdBy_idx').on(table.createdBy),
    index('ingredientIncident_lotId_idx').on(table.lotId),
    index('ingredientIncident_orderId_idx').on(table.orderId),
    index('ingredientIncident_organizationId_discoveredAt_idx').on(
      table.organizationId,
      table.discoveredAt,
    ),
    index('ingredientIncident_resolvedBy_idx').on(table.resolvedBy),
    check(
      'ingredientIncident_resolved_check',
      sql`${table.resolvedAt} is null or ${table.action} is not null`,
    ),
  ],
).enableRLS();

// https://schema.org/Recipe
export const recipe = pgTable(
  'recipe',
  {
    id: text('id').primaryKey(),
    menuItemId: text('menu_item_id').references(() => menuItem.id, {
      onDelete: 'set null',
    }),
    modifierId: text('modifier_id').references(() => modifier.id, {
      onDelete: 'set null',
    }),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    recipeInstructions: jsonb('recipe_instructions').$type<LocalizedText[]>(),
    recipeYield: integer('recipe_yield').notNull().default(1),
    recipeYieldQuantity: numeric('recipe_yield_quantity', {
      precision: 12,
      scale: 3,
    }),
    recipeYieldUnitCode: unitCodeEnum('recipe_yield_unit_code'),
    shelfLifeDays: integer('shelf_life_days'),
    ...timestamps,
  },
  (table) => [
    index('recipe_organizationId_idx').on(table.organizationId),
    uniqueIndex('recipe_menuItemId_uidx').on(table.menuItemId),
    uniqueIndex('recipe_modifierId_uidx').on(table.modifierId),
    check(
      'recipe_menuItemId_modifierId_check',
      sql`${table.menuItemId} is null or ${table.modifierId} is null`,
    ),
    check('recipe_shelfLifeDays_check', sql`${table.shelfLifeDays} > 0`),
  ],
).enableRLS();

export type Recipe = typeof recipe.$inferSelect;

// https://schema.org/HowToSupply
export const recipeIngredient = pgTable(
  'recipe_ingredient',
  {
    id: text('id').primaryKey(),
    ingredientId: text('ingredient_id')
      .notNull()
      .references(() => ingredient.id, { onDelete: 'restrict' }),
    recipeId: text('recipe_id')
      .notNull()
      .references(() => recipe.id, { onDelete: 'cascade' }),
    requiredQuantity: numeric('required_quantity', {
      precision: 12,
      scale: 3,
    }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('recipeIngredient_ingredientId_idx').on(table.ingredientId),
    uniqueIndex('recipeIngredient_recipeId_ingredientId_uidx').on(
      table.recipeId,
      table.ingredientId,
    ),
  ],
).enableRLS();

export type RecipeIngredient = typeof recipeIngredient.$inferSelect;

export const takeawayPackaging = pgTable(
  'takeaway_packaging',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    servingTemperature: servingTemperatureEnum('serving_temperature').notNull(),
    cupSize: cupSizeEnum('cup_size').notNull(),
    cupSeal: cupSealEnum('cup_seal').notNull(),
    recipeId: text('recipe_id')
      .notNull()
      .references(() => recipe.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex(
      'takeawayPackaging_organizationId_temperature_size_seal_uidx',
    ).on(
      table.organizationId,
      table.servingTemperature,
      table.cupSize,
      table.cupSeal,
    ),
    index('takeawayPackaging_recipeId_idx').on(table.recipeId),
  ],
).enableRLS();

export type TakeawayPackaging = typeof takeawayPackaging.$inferSelect;

export const supplierRelations = relations(supplier, ({ one, many }) => ({
  organization: one(organization, {
    fields: [supplier.organizationId],
    references: [organization.id],
  }),
  ingredients: many(ingredient),
}));

export const ingredientRelations = relations(ingredient, ({ one, many }) => ({
  organization: one(organization, {
    fields: [ingredient.organizationId],
    references: [organization.id],
  }),
  inventoryTransactions: many(inventoryTransaction),
  supplier: one(supplier, {
    fields: [ingredient.supplierId],
    references: [supplier.id],
  }),
  recipeIngredients: many(recipeIngredient),
}));

export const inventoryReceiptRelations = relations(
  inventoryReceipt,
  ({ one, many }) => ({
    organization: one(organization, {
      fields: [inventoryReceipt.organizationId],
      references: [organization.id],
    }),
    supplier: one(supplier, {
      fields: [inventoryReceipt.supplierId],
      references: [supplier.id],
    }),
    inventoryTransactions: many(inventoryTransaction),
  }),
);

export const inventoryTransactionRelations = relations(
  inventoryTransaction,
  ({ one }) => ({
    ingredient: one(ingredient, {
      fields: [inventoryTransaction.ingredientId],
      references: [ingredient.id],
    }),
    order: one(order, {
      fields: [inventoryTransaction.orderId],
      references: [order.id],
    }),
    organization: one(organization, {
      fields: [inventoryTransaction.organizationId],
      references: [organization.id],
    }),
    receipt: one(inventoryReceipt, {
      fields: [inventoryTransaction.receiptId],
      references: [inventoryReceipt.id],
    }),
  }),
);

export const recipeRelations = relations(recipe, ({ one, many }) => ({
  menuItem: one(menuItem, {
    fields: [recipe.menuItemId],
    references: [menuItem.id],
  }),
  modifier: one(modifier, {
    fields: [recipe.modifierId],
    references: [modifier.id],
  }),
  organization: one(organization, {
    fields: [recipe.organizationId],
    references: [organization.id],
  }),
  recipeIngredients: many(recipeIngredient),
}));

export const recipeIngredientRelations = relations(
  recipeIngredient,
  ({ one }) => ({
    ingredient: one(ingredient, {
      fields: [recipeIngredient.ingredientId],
      references: [ingredient.id],
    }),
    recipe: one(recipe, {
      fields: [recipeIngredient.recipeId],
      references: [recipe.id],
    }),
  }),
);
