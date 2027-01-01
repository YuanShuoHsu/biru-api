import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash, randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  min,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';

import { alias } from 'drizzle-orm/pg-core';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import { UNIT_FACTORS } from '../common/constants/units.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  catalogItem,
  catalogModifier,
  catalogModifierGroup,
} from '../db/schema/catalog.js';
import {
  ingredient,
  inventoryLot,
  inventoryLotAllocation,
  inventoryReceipt,
  inventorySubmission,
  inventoryTransaction,
  inventoryTransferItem,
  purchaseOrder,
  recipe,
  recipeIngredient,
  supplier,
  takeawayPackaging,
  type InventoryTransaction,
  type WasteReason,
} from '../db/schema/inventory.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import { order, orderItem } from '../db/schema/orders.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  INVENTORY_TRANSFER_EVENT,
  type InventoryTransferEvent,
} from '../events/inventory-transfer.event.js';
import {
  LOW_STOCK_REACHED_EVENT,
  type LowStockReachedEvent,
} from '../events/low-stock-reached.event.js';
import { notFoundError as menuNotFoundError } from '../menus/menu-errors.js';
import {
  loadStoreModifierIds,
  ownedByStore,
} from '../menus/store-catalog-reads.js';
import { servingsByModifierId as modifierServings } from '../orders/eligible-quantity.js';

import {
  dailyLimitCaps,
  SAMPLE_WEEKS,
  sameWeekdayWindows,
  suggestBatches,
} from './batch-suggestions.js';
import { BatchSuggestionDto } from './dto/batch-suggestion-response.dto.js';
import { CreateIngredientBatchDto } from './dto/create-ingredient-batch.dto.js';
import { CreateIngredientWasteDto } from './dto/create-ingredient-waste.dto.js';
import { CreateInventoryReceiptDto } from './dto/create-inventory-receipt.dto.js';
import { CreateInventoryTransactionDto } from './dto/create-inventory-transaction.dto.js';
import { CreateProductWasteDto } from './dto/create-product-waste.dto.js';
import { HoldLotDto } from './dto/hold-lot.dto.js';
import { IngredientMenuItemDto } from './dto/ingredient-menu-item-response.dto.js';
import { IngredientLotResponseDto } from './dto/ingredient-lot-response.dto.js';
import { OpenedLotResponseDto } from './dto/opened-lot-response.dto.js';
import {
  INVENTORY_TRANSACTION_DATE_FILTER_FIELDS,
  INVENTORY_TRANSACTION_ENUM_FILTER_FIELDS,
  INVENTORY_TRANSACTION_NUMBER_FILTER_FIELDS,
  INVENTORY_TRANSACTION_STRING_FILTER_FIELDS,
  InventoryTransactionExportQueryDto,
  InventoryTransactionPaginationQueryDto,
} from './dto/inventory-transaction-pagination-query.dto.js';
import {
  INVENTORY_RECEIPT_BOOLEAN_FILTER_FIELDS,
  INVENTORY_RECEIPT_DATE_FILTER_FIELDS,
  INVENTORY_RECEIPT_NUMBER_FILTER_FIELDS,
  INVENTORY_RECEIPT_PURCHASING_FIELDS,
  INVENTORY_RECEIPT_STRING_FILTER_FIELDS,
  InventoryReceiptPaginationQueryDto,
} from './dto/inventory-receipt-pagination-query.dto.js';
import {
  InventoryReceiptListResponseDto,
  InventoryReceiptResponseDto,
  InventoryReceiptSuggestionDto,
} from './dto/inventory-receipt-response.dto.js';
import {
  InventoryTransactionResponseDto,
  InventoryTransactionWithShortfallsResponseDto,
  type InventoryTransactionReason,
} from './dto/inventory-transaction-response.dto.js';
import {
  IngredientPriceHistoryService,
  unitPriceOfQuote,
} from './ingredient-price-history.service.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { lowStockSql } from './low-stock.js';
import { QUANTITY_TOLERANCE } from './menu-stock.service.js';
import {
  businessDayOf,
  loadBusinessDay,
  loadBusinessDayInfo,
  loadOpeningCalendar,
  type BusinessDayInfo,
} from './offer-daily-limit.js';
import { receiptInvoiceMissing } from './supplier-billing.js';
import { baseQuantityOf, pricingOf, unitPriceSql } from './pricing.js';
import {
  RECEIVABLE_STATUSES,
  receivedStatusOf,
} from './purchase-order-receipts.js';
import { sameLotsCondition } from './same-lots.js';
import {
  isTransferIn,
  loadLotTransfers,
  transferredFrom,
} from './transfer-sql.js';
import { packagingKey, takeawayPackagingKey } from './takeaway-packaging.js';

type Submitted<T> = {
  lowStock: LowStockReachedEvent['ingredients'];
  response: T;
};

const withoutUnitCost = <T extends { unitCost: string | null }>(
  { unitCost, ...rest }: T,
  canReadPurchasing: boolean,
) => ({ ...rest, ...(canReadPurchasing && { unitCost }) });

export type Tx = Pick<DrizzleDB, 'insert' | 'select' | 'update'>;

export type StockSource = { menuItemId: string } | { modifierId: string };

type LotSource = Pick<
  InventoryTransaction,
  'id' | 'ingredientId' | 'organizationId' | 'quantity'
> &
  Partial<
    Pick<InventoryTransaction, 'productionBatchId' | 'receiptId' | 'unitCost'>
  > & {
    expiresOn?: string | null;
    openedAt?: Date | null;
    openedBy?: string | null;
  };

const holder = alias(user, 'holder');

export type ReturnableLot = { lotId: string; quantity: number };

export const shortfallOf = (used: number, inventoryLevel: string) =>
  Math.min(used, used - Math.max(0, Number(inventoryLevel)));

const expiryDateOf = (madeAt: Date, shelfLifeDays: number | null) =>
  shelfLifeDays
    ? platformDateString(
        new Date(madeAt.getTime() + (shelfLifeDays - 1) * DAY_MS),
      )
    : null;

export const LOT_CONSUMPTION_ORDER = [
  asc(inventoryLot.expiresOn),
  asc(inventoryLot.openedAt),
  asc(inventoryLot.createdAt),
  asc(inventoryLot.id),
];

const toOpenedLot = ({
  expiresOn,
  id,
  openedAt,
  remaining,
}: typeof inventoryLot.$inferSelect): OpenedLotResponseDto => ({
  expiresOn,
  id,
  openedAt: openedAt!,
  remaining,
});

export const toMilli = (value: string | number) =>
  Math.round(Number(value) * 1000);
export const fromMilli = (milli: number) => (milli / 1000).toFixed(3);

export class InsufficientStockError extends Error {
  constructor(readonly source: StockSource) {
    super(`Insufficient stock for ${JSON.stringify(source)}`);
  }
}

const reachesThreshold = (
  level: number,
  nextLevel: number,
  threshold: string | null,
) =>
  threshold !== null &&
  level > Number(threshold) &&
  nextLevel <= Number(threshold);

const INVENTORY_TRANSACTION_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  unitCost: 'last',
  note: 'last',
  wasteReason: 'last',
};

const INVENTORY_RECEIPT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  supplierName: 'last',
  note: 'last',
  totalCost: 'last',
};

const RECEIPT_COLUMNS = {
  id: inventoryReceipt.id,
  createdAt: inventoryReceipt.createdAt,
  createdBy: inventoryReceipt.createdBy,
  note: inventoryReceipt.note,
  organizationId: inventoryReceipt.organizationId,
  purchaseOrderId: inventoryReceipt.purchaseOrderId,
  receivedAt: inventoryReceipt.receivedAt,
  invoiceMissing: receiptInvoiceMissing,
  supplierBillId: inventoryReceipt.supplierBillId,
  supplierId: inventoryReceipt.supplierId,
  supplierName: supplier.name,
  updatedAt: inventoryReceipt.updatedAt,
};

const receiptLineCost = sql<
  string | null
>`round(${inventoryTransaction.quantity} * ${inventoryTransaction.unitCost}, 2)`;

export const receiptTotalCost = sql<
  string | null
>`(select case when count(*) = count(${inventoryTransaction.unitCost})
  then sum(${receiptLineCost}) end
  from ${inventoryTransaction} where ${eq(inventoryTransaction.receiptId, inventoryReceipt.id)})`;

export const INVENTORY_TRANSACTION_EXPORT_MAX_ROWS = 10_000;

@Injectable()
export class InventoryTransactionsService {
  private readonly logger = new Logger(InventoryTransactionsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly ingredientPriceHistoryService: IngredientPriceHistoryService,
  ) {}

  async findAll(
    ingredientId: string,
    query: InventoryTransactionPaginationQueryDto = {},
    canReadPurchasing = true,
  ): Promise<{ data: InventoryTransactionResponseDto[]; total: number }> {
    const { limit = 10, offset = 0 } = query;
    const { rows, where } = this.ledgerQuery(
      ingredientId,
      query,
      canReadPurchasing,
    );
    const [data, [{ total }]] = await Promise.all([
      rows.limit(limit).offset(offset),
      this.db
        .select({ total: count() })
        .from(inventoryTransaction)
        .leftJoin(order, eq(order.id, inventoryTransaction.orderId))
        .leftJoin(user, eq(user.id, inventoryTransaction.createdBy))
        .where(where),
    ]);

    return { data: data.map(this.toLedgerRow(canReadPurchasing)), total };
  }

  async findAllForExport(
    ingredientId: string,
    query: InventoryTransactionExportQueryDto,
    canReadPurchasing: boolean,
  ): Promise<InventoryTransactionResponseDto[]> {
    const { rows } = this.ledgerQuery(ingredientId, query, canReadPurchasing);
    const found = await rows.limit(INVENTORY_TRANSACTION_EXPORT_MAX_ROWS + 1);
    if (found.length > INVENTORY_TRANSACTION_EXPORT_MAX_ROWS)
      throw badRequestError('inventoryTransactionExportTooLarge', undefined, {
        max: INVENTORY_TRANSACTION_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    return found.map(this.toLedgerRow(canReadPurchasing));
  }

  private ledgerQuery(
    ingredientId: string,
    query: InventoryTransactionExportQueryDto,
    canReadPurchasing: boolean,
  ) {
    const {
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    // 成本欄位剝掉後仍能被排序、篩選與快速搜尋反推，三條路要一起封
    if (!canReadPurchasing && [sortBy, filterField].includes('unitCost'))
      throw accessForbiddenError();

    const reason = sql<InventoryTransactionReason>`case
      when ${inventoryTransaction.lotHold} and ${inventoryTransaction.quantity} <= 0 then 'hold'
      when ${inventoryTransaction.lotHold} then 'release'
      when ${inventoryTransaction.productionBatchId} is not null then 'batch'
      when ${inventoryTransaction.wasteReason} is not null then 'waste'
      when ${inventoryTransaction.receiptId} is not null then 'receive'
      when ${inventoryTransaction.transferItemId} is not null and ${inventoryTransaction.quantity} <= 0 then 'transferOut'
      when ${isTransferIn} then 'transferIn'
      when ${inventoryTransaction.transferItemId} is not null then 'transferReturn'
      when ${inventoryTransaction.orderId} is null then 'count'
      when ${inventoryTransaction.quantity} <= 0 then 'consume'
      else 'restore'
    end`;

    const ledger = this.db
      .select({
        id: inventoryTransaction.id,
        balance: sql<string>`sum(${inventoryTransaction.quantity}) over (
          order by ${inventoryTransaction.createdAt}, ${inventoryTransaction.id}
        )`.as('balance'),
      })
      .from(inventoryTransaction)
      .where(eq(inventoryTransaction.ingredientId, ingredientId))
      .as('ledger');

    const fieldMap: Record<string, Column | SQL> = {
      quantity: inventoryTransaction.quantity,
      unitCost: inventoryTransaction.unitCost,
      note: inventoryTransaction.note,
      reason,
      wasteReason: sql`${inventoryTransaction.wasteReason}::text`,
      createdAt: inventoryTransaction.createdAt,
    };

    const tiebreakers = [
      orderByDirection(inventoryTransaction.createdAt, sortDirection),
      orderByDirection(inventoryTransaction.id, sortDirection),
    ];
    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            INVENTORY_TRANSACTION_SORT_NULLS[sortBy],
          ),
          ...tiebreakers,
        ]
      : tiebreakers;

    const where = and(
      eq(inventoryTransaction.ingredientId, ingredientId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            INVENTORY_TRANSACTION_STRING_FILTER_FIELDS,
            INVENTORY_TRANSACTION_DATE_FILTER_FIELDS,
            INVENTORY_TRANSACTION_ENUM_FILTER_FIELDS,
            INVENTORY_TRANSACTION_NUMBER_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: INVENTORY_TRANSACTION_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(
            sql`${inventoryTransaction.quantity}::text`,
            `%${escapeLike(value)}%`,
          ),
          ...(canReadPurchasing
            ? [
                ilike(
                  sql`${inventoryTransaction.unitCost}::text`,
                  `%${escapeLike(value)}%`,
                ),
              ]
            : []),
          ilike(inventoryTransaction.note, `%${escapeLike(value)}%`),
          ilike(order.orderNumber, `%${escapeLike(value)}%`),
          ilike(order.confirmationNumber, `%${escapeLike(value)}%`),
          ilike(user.name, `%${escapeLike(value)}%`),
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(inventoryTransaction.createdAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );

    const rows = this.db
      .select({
        inventoryTransaction,
        balance: ledger.balance,
        confirmationNumber: order.confirmationNumber,
        createdByEmail: user.email,
        createdByName: user.name,
        orderNumber: order.orderNumber,
        reason,
        transferId: inventoryTransferItem.transferId,
      })
      .from(inventoryTransaction)
      .innerJoin(ledger, eq(ledger.id, inventoryTransaction.id))
      .leftJoin(
        inventoryTransferItem,
        eq(inventoryTransferItem.id, inventoryTransaction.transferItemId),
      )
      .leftJoin(order, eq(order.id, inventoryTransaction.orderId))
      .leftJoin(user, eq(user.id, inventoryTransaction.createdBy))
      .where(where)
      .orderBy(...orderBy);

    return { rows, where };
  }

  private toLedgerRow =
    (canReadPurchasing: boolean) =>
    ({
      inventoryTransaction: { unitCost, ...row },
      balance,
      confirmationNumber,
      createdByEmail,
      createdByName,
      orderNumber,
      reason,
      transferId,
    }: {
      inventoryTransaction: InventoryTransaction;
      balance: string;
      confirmationNumber: string | null;
      createdByEmail?: string | null;
      createdByName?: string | null;
      orderNumber: string | null;
      reason: InventoryTransactionReason;
      transferId?: string | null;
    }): InventoryTransactionResponseDto => ({
      ...row,
      ...(canReadPurchasing && { unitCost }),
      balance,
      confirmationNumber,
      createdByEmail,
      createdByName,
      orderNumber,
      reason,
      transferId,
    });

  async create(
    ingredientId: string,
    dto: CreateInventoryTransactionDto,
    {
      canReadPurchasing = true,
      createdBy,
    }: { canReadPurchasing?: boolean; createdBy?: string } = {},
  ): Promise<InventoryTransactionResponseDto> {
    const { created, lowStock } = await this.db.transaction((tx) =>
      this.recordCount(ingredientId, dto, tx, createdBy),
    );
    this.notifyLowStock(created.organizationId, lowStock);

    const { unitCost, ...rest } = created;

    return { ...rest, ...(canReadPurchasing && { unitCost }) };
  }

  async recordCount(
    ingredientId: string,
    dto: CreateInventoryTransactionDto,
    tx: Tx,
    createdBy?: string,
    {
      openingStock = false,
      replaceLots = false,
    }: { openingStock?: boolean; replaceLots?: boolean } = {},
  ): Promise<{
    created: InventoryTransactionResponseDto;
    lowStock: LowStockReachedEvent['ingredients'];
  }> {
    const [found] = await tx
      .select({
        organizationId: ingredient.organizationId,
        inventoryLevel: ingredient.inventoryLevel,
        lowStockThreshold: ingredient.lowStockThreshold,
        name: ingredient.name,
        unitPrice: unitPriceSql,
        unlimitedStock: ingredient.unlimitedStock,
      })
      .from(ingredient)
      .where(eq(ingredient.id, ingredientId))
      .for('update');
    if (!found) throw notFoundError('ingredientNotFound');

    const inventoryLevel = Number(dto.inventoryLevel);
    const quantity = inventoryLevel - Number(found.inventoryLevel);
    const unitPrice = found.unitPrice?.toString() ?? null;

    const [created] = await tx
      .insert(inventoryTransaction)
      .values({
        id: randomUUID(),
        createdBy,
        ingredientId,
        note: dto.note,
        openingStock,
        organizationId: found.organizationId,
        quantity: String(quantity),
        // 進價一律由食材規格推算，不採信呼叫端傳來的值
        unitCost: quantity > 0 ? unitPrice : null,
      })
      .returning();

    const [{ balance }] = await tx
      .update(ingredient)
      .set({ inventoryLevel: String(inventoryLevel) })
      .where(eq(ingredient.id, ingredientId))
      .returning({ balance: ingredient.inventoryLevel });
    const lotCost = await this.syncLots(
      tx,
      created,
      replaceLots ? '0' : balance,
    );
    if (replaceLots)
      await this.syncLots(tx, { ...created, unitCost: unitPrice }, balance);

    return {
      created: {
        ...created,
        ...lotCost,
        balance,
        confirmationNumber: null,
        orderNumber: null,
        reason: 'count',
      },
      lowStock:
        !found.unlimitedStock &&
        reachesThreshold(
          Number(found.inventoryLevel),
          inventoryLevel,
          found.lowStockThreshold,
        )
          ? [{ id: ingredientId, name: found.name }]
          : [],
    };
  }

  notifyLowStock(
    organizationId: string,
    ingredients: LowStockReachedEvent['ingredients'],
  ): void {
    if (ingredients.length)
      this.eventEmitter.emit(LOW_STOCK_REACHED_EVENT, {
        organizationId,
        ingredients,
      } satisfies LowStockReachedEvent);
  }

  /**
   * 同一把鍵只動一次庫存；沒收到回應的重送回傳第一次的結果。
   * 先寫入鍵再動庫存，同時送出的第二個要求會在唯一索引上等到第一個結束。
   */
  private async submitOnce<T>(
    organizationId: string,
    idempotencyKey: string | null,
    request: object,
    submit: (tx: Tx) => Promise<Submitted<T>>,
  ): Promise<Submitted<T>> {
    return this.db.transaction(async (tx) => {
      if (!idempotencyKey) return submit(tx);

      const idempotencyFingerprint = createHash('sha256')
        .update(JSON.stringify(request))
        .digest('hex');
      const ofKey = and(
        eq(inventorySubmission.organizationId, organizationId),
        eq(inventorySubmission.idempotencyKey, idempotencyKey),
      );
      const [claimed] = await tx
        .insert(inventorySubmission)
        .values({ idempotencyFingerprint, idempotencyKey, organizationId })
        .onConflictDoNothing()
        .returning({ idempotencyKey: inventorySubmission.idempotencyKey });

      if (!claimed) {
        const [existing] = await tx
          .select()
          .from(inventorySubmission)
          .where(ofKey);
        if (existing.idempotencyFingerprint !== idempotencyFingerprint)
          throw conflictError('submissionIdempotencyConflict');
        return { lowStock: [], response: existing.response as T };
      }

      const submitted = await submit(tx);
      await tx
        .update(inventorySubmission)
        .set({ response: submitted.response })
        .where(ofKey);
      return submitted;
    });
  }

  async produceBatch(
    organizationId: string,
    ingredientId: string,
    dto: CreateIngredientBatchDto,
    canReadPurchasing = true,
    createdBy?: string,
    idempotencyKey: string | null = null,
  ): Promise<InventoryTransactionWithShortfallsResponseDto> {
    const { expiresOn, note, quantity } = dto;
    const { lowStock, response } = await this.submitOnce(
      organizationId,
      idempotencyKey,
      { action: 'batch', ingredientId, ...dto },
      async (tx) => {
        const [target] = await tx
          .select({
            recipeId: ingredient.recipeId,
            recipeYieldQuantity: recipe.recipeYieldQuantity,
            recipeYieldUnitCode: recipe.recipeYieldUnitCode,
            shelfLifeDays: recipe.shelfLifeDays,
            unitPrice: unitPriceSql,
          })
          .from(ingredient)
          .leftJoin(recipe, eq(recipe.id, ingredient.recipeId))
          .where(
            and(
              eq(ingredient.id, ingredientId),
              eq(ingredient.organizationId, organizationId),
            ),
          );
        if (!target) throw notFoundError('ingredientNotFound');
        if (!target.recipeId) throw badRequestError('sourceRecipeRequired');

        const { recipeYieldQuantity, recipeYieldUnitCode } = target;
        const yieldQuantity =
          recipeYieldQuantity && recipeYieldUnitCode
            ? Number(recipeYieldQuantity) * UNIT_FACTORS[recipeYieldUnitCode]
            : 0;
        if (!yieldQuantity) throw badRequestError('sourceRecipeYieldMissing');

        const produced = Number(quantity);
        const materials = await tx
          .select({
            ingredientId: recipeIngredient.ingredientId,
            requiredQuantity: recipeIngredient.requiredQuantity,
          })
          .from(recipeIngredient)
          .innerJoin(
            ingredient,
            eq(ingredient.id, recipeIngredient.ingredientId),
          )
          .where(
            and(
              eq(recipeIngredient.recipeId, target.recipeId),
              eq(ingredient.unlimitedStock, false),
            ),
          )
          .orderBy(asc(recipeIngredient.sortOrder), asc(recipeIngredient.id));
        const used = materials.map(({ ingredientId, requiredQuantity }) => ({
          ingredientId,
          quantity: (Number(requiredQuantity) * produced) / yieldQuantity,
        }));

        const ids = new Set([
          ingredientId,
          ...used.map(({ ingredientId }) => ingredientId),
        ]);
        const locked = await tx
          .select({
            id: ingredient.id,
            inventoryLevel: ingredient.inventoryLevel,
            name: ingredient.name,
            unitCode: ingredient.unitCode,
          })
          .from(ingredient)
          .where(inArray(ingredient.id, [...ids]))
          .orderBy(asc(ingredient.id))
          .for('update');
        if (locked.length !== ids.size)
          throw notFoundError('ingredientNotFound');

        const shortfalls = used.flatMap(({ ingredientId, quantity }) => {
          const material = locked.find(({ id }) => id === ingredientId);
          if (!material) return [];
          const shortfall = shortfallOf(quantity, material.inventoryLevel);
          return shortfall > QUANTITY_TOLERANCE
            ? [
                {
                  id: material.id,
                  name: material.name,
                  unitCode: material.unitCode,
                  shortfall: shortfall.toFixed(3),
                },
              ]
            : [];
        });

        const batchOptions = {
          createdBy,
          productionBatchId: randomUUID(),
          note,
          organizationId,
        };
        const consumed = await this.record(
          used.map(({ ingredientId, quantity }) => ({
            ingredientId,
            quantity: -quantity,
          })),
          batchOptions,
          tx,
        );
        const [{ materialExpiresOn }] = consumed.created.length
          ? await tx
              .select({ materialExpiresOn: min(inventoryLot.expiresOn) })
              .from(inventoryLotAllocation)
              .innerJoin(
                inventoryLot,
                eq(inventoryLot.id, inventoryLotAllocation.lotId),
              )
              .where(
                inArray(
                  inventoryLotAllocation.transactionId,
                  consumed.created.map(({ id }) => id),
                ),
              )
          : [{ materialExpiresOn: null }];
        const [earliestExpiresOn = null] = [
          expiryDateOf(new Date(), target.shelfLifeDays),
          materialExpiresOn,
        ]
          .filter((date): date is string => date !== null)
          .sort();
        const producedRecord = await this.record(
          [
            {
              expiresOn: expiresOn ?? earliestExpiresOn,
              ingredientId,
              quantity: produced,
              unitCost: target.unitPrice?.toString() ?? null,
            },
          ],
          batchOptions,
          tx,
        );

        const [{ balance }] = await tx
          .select({ balance: ingredient.inventoryLevel })
          .from(ingredient)
          .where(eq(ingredient.id, ingredientId));

        return {
          lowStock: [...consumed.lowStock, ...producedRecord.lowStock],
          response: {
            ...producedRecord.created[0],
            balance,
            confirmationNumber: null,
            orderNumber: null,
            reason: 'batch' as const,
            shortfalls,
          },
        };
      },
    );

    this.notifyLowStock(organizationId, lowStock);

    return withoutUnitCost(response, canReadPurchasing);
  }

  async waste(
    ingredientId: string,
    dto: CreateIngredientWasteDto,
    canReadPurchasing = true,
    createdBy?: string,
    idempotencyKey: string | null = null,
  ): Promise<InventoryTransactionWithShortfallsResponseDto> {
    const { note, quantity, wasteReason } = dto;
    const [target] = await this.db
      .select({ organizationId: ingredient.organizationId })
      .from(ingredient)
      .where(eq(ingredient.id, ingredientId));
    if (!target) throw notFoundError('ingredientNotFound');
    const { organizationId } = target;

    const { lowStock, response } = await this.submitOnce(
      organizationId,
      idempotencyKey,
      { action: 'waste', ingredientId, ...dto },
      async (tx) => {
        const [found] = await tx
          .select({
            id: ingredient.id,
            inventoryLevel: ingredient.inventoryLevel,
            name: ingredient.name,
            unitCode: ingredient.unitCode,
            unitPrice: unitPriceSql,
            unlimitedStock: ingredient.unlimitedStock,
          })
          .from(ingredient)
          .where(eq(ingredient.id, ingredientId))
          .for('update');
        if (!found) throw notFoundError('ingredientNotFound');
        if (found.unlimitedStock) throw badRequestError('unlimitedStockWaste');

        const shortfall = shortfallOf(Number(quantity), found.inventoryLevel);

        const {
          created: [wasted],
          lowStock,
        } = await this.record(
          [
            {
              ingredientId,
              quantity: -Number(quantity),
              unitCost: found.unitPrice?.toString() ?? null,
            },
          ],
          {
            createdBy,
            note,
            organizationId,
            wasteReason,
          },
          tx,
        );

        const [{ balance }] = await tx
          .select({ balance: ingredient.inventoryLevel })
          .from(ingredient)
          .where(eq(ingredient.id, ingredientId));

        return {
          lowStock,
          response: {
            ...wasted,
            balance,
            confirmationNumber: null,
            orderNumber: null,
            reason: 'waste' as const,
            shortfalls:
              shortfall > QUANTITY_TOLERANCE
                ? [
                    {
                      id: found.id,
                      name: found.name,
                      unitCode: found.unitCode,
                      shortfall: shortfall.toFixed(3),
                    },
                  ]
                : [],
          },
        };
      },
    );

    this.notifyLowStock(organizationId, lowStock);

    return withoutUnitCost(response, canReadPurchasing);
  }

  async findLots(
    ingredientId: string,
    canReadPurchasing: boolean,
  ): Promise<IngredientLotResponseDto[]> {
    const rows = await this.db
      .select({
        createdAt: inventoryLot.createdAt,
        expiresOn: inventoryLot.expiresOn,
        heldAt: inventoryLot.heldAt,
        heldBy: inventoryLot.heldBy,
        heldByEmail: holder.email,
        heldByName: holder.name,
        heldQuantity: inventoryLot.heldQuantity,
        holdReason: inventoryLot.holdReason,
        id: inventoryLot.id,
        openedAt: inventoryLot.openedAt,
        openedBy: inventoryLot.openedBy,
        openedByEmail: user.email,
        openedByName: user.name,
        productionBatchId: inventoryLot.productionBatchId,
        quantity: inventoryLot.quantity,
        receiptId: inventoryLot.receiptId,
        remaining: inventoryLot.remaining,
        supplierLotNumber: inventoryTransaction.supplierLotNumber,
        transferId: inventoryTransferItem.transferId,
        transferredFrom,
        unitCost: inventoryLot.unitCost,
      })
      .from(inventoryLot)
      .leftJoin(
        inventoryTransaction,
        eq(inventoryTransaction.id, inventoryLot.transactionId),
      )
      .leftJoin(
        inventoryTransferItem,
        eq(inventoryTransferItem.id, inventoryTransaction.transferItemId),
      )
      .leftJoin(holder, eq(holder.id, inventoryLot.heldBy))
      .leftJoin(user, eq(user.id, inventoryLot.openedBy))
      .where(
        and(
          eq(inventoryLot.ingredientId, ingredientId),
          or(gt(inventoryLot.remaining, '0'), isNotNull(inventoryLot.heldAt)),
        ),
      )
      .orderBy(
        asc(sql`${inventoryLot.heldAt} is not null`),
        ...LOT_CONSUMPTION_ORDER,
      );

    return rows.map(({ unitCost, ...row }) => ({
      ...row,
      ...(canReadPurchasing && { unitCost }),
    }));
  }

  async holdLot(
    ingredientId: string,
    lotId: string,
    { reason }: HoldLotDto,
    heldBy: string,
  ): Promise<void> {
    const { lotIds, lowStock, organizationId } = await this.db.transaction(
      async (tx) => {
        const { organizationId, unlimitedStock } = await this.lockIngredient(
          tx,
          ingredientId,
        );
        if (unlimitedStock) throw badRequestError('unlimitedStockHold');

        const lots = await this.lockSameLots(tx, ingredientId, lotId);
        const target = lots.find(({ id }) => id === lotId)!;
        if (target.heldAt) throw conflictError('lotAlreadyHeld');
        if (!Number(target.remaining)) throw badRequestError('lotEmpty');

        const lowStock = await this.holdLots(
          tx,
          lots.filter(({ heldAt }) => !heldAt),
          { heldBy, reason },
        );

        return { lotIds: lots.map(({ id }) => id), lowStock, organizationId };
      },
    );

    this.notifyLowStock(organizationId, lowStock);
    await this.notifyTransferredLotsHeld(lotIds);
  }

  private async notifyTransferredLotsHeld(lotIds: string[]): Promise<void> {
    const transfers = await loadLotTransfers(this.db, lotIds);
    for (const [transferId, { ingredientName, organizationId }] of new Map(
      transfers.map((transfer) => [transfer.transferId, transfer]),
    ))
      this.eventEmitter.emit(INVENTORY_TRANSFER_EVENT, {
        ingredientName,
        kind: 'held',
        organizationId,
        transferId,
      } satisfies InventoryTransferEvent);
  }

  async holdLots(
    tx: Tx,
    lots: Pick<
      typeof inventoryLot.$inferSelect,
      'id' | 'ingredientId' | 'organizationId' | 'remaining'
    >[],
    { heldBy, reason }: { heldBy: string | null; reason: string | null },
  ): Promise<LowStockReachedEvent['ingredients']> {
    const lowStock: LowStockReachedEvent['ingredients'] = [];
    for (const { id, ingredientId, organizationId, remaining } of lots) {
      if (!Number(remaining)) continue;
      const held = await this.record(
        [{ ingredientId, quantity: -Number(remaining) }],
        {
          createdBy: heldBy ?? undefined,
          drawnLotId: id,
          lotHold: true,
          note: reason,
          organizationId,
        },
        tx,
      );
      await tx
        .update(inventoryLot)
        .set({
          heldAt: new Date(),
          heldBy,
          heldQuantity: remaining,
          holdReason: reason,
        })
        .where(eq(inventoryLot.id, id));
      lowStock.push(...held.lowStock);
    }

    return lowStock;
  }

  async releaseLot(
    ingredientId: string,
    lotId: string,
    note: string | null | undefined,
    createdBy: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { organizationId } = await this.lockIngredient(tx, ingredientId);
      for (const lot of await this.lockHeldLots(tx, ingredientId, lotId))
        await this.releaseHeldLot(tx, lot, { createdBy, note, organizationId });
    });
  }

  async discardLot(
    ingredientId: string,
    lotId: string,
    note: string | null | undefined,
    createdBy: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { organizationId, unitPrice, unlimitedStock } =
        await this.lockIngredient(tx, ingredientId);
      if (unlimitedStock) throw badRequestError('unlimitedStockWaste');

      const wasteBatchId = randomUUID();
      for (const lot of await this.lockHeldLots(tx, ingredientId, lotId)) {
        await this.releaseHeldLot(tx, lot, { createdBy, note, organizationId });
        await this.record(
          [
            {
              ingredientId,
              quantity: -Number(lot.heldQuantity),
              unitCost: lot.unitCost ?? unitPrice?.toString() ?? null,
            },
          ],
          {
            createdBy,
            drawnLotId: lot.id,
            note,
            organizationId,
            wasteBatchId,
            wasteReason: 'unsafe',
          },
          tx,
        );
      }
    });
  }

  private async lockIngredient(tx: Tx, ingredientId: string) {
    const [found] = await tx
      .select({
        organizationId: ingredient.organizationId,
        unitPrice: unitPriceSql,
        unlimitedStock: ingredient.unlimitedStock,
      })
      .from(ingredient)
      .where(eq(ingredient.id, ingredientId))
      .for('update');
    if (!found) throw notFoundError('ingredientNotFound');

    return found;
  }

  private async lockSameLots(tx: Tx, ingredientId: string, lotId: string) {
    const sameLots = await sameLotsCondition(tx, ingredientId, lotId);
    if (!sameLots) throw notFoundError('lotNotFound');

    return tx
      .select()
      .from(inventoryLot)
      .where(sameLots)
      .orderBy(...LOT_CONSUMPTION_ORDER)
      .for('update');
  }

  private async lockHeldLots(tx: Tx, ingredientId: string, lotId: string) {
    const lots = await this.lockSameLots(tx, ingredientId, lotId);
    if (!lots.find(({ id }) => id === lotId)!.heldAt)
      throw conflictError('lotNotHeld');

    return lots.filter(({ heldAt }) => heldAt);
  }

  private async releaseHeldLot(
    tx: Tx,
    lot: typeof inventoryLot.$inferSelect,
    options: {
      createdBy: string;
      note?: string | null;
      organizationId: string;
    },
  ): Promise<void> {
    const quantity = Number(lot.heldQuantity);
    await tx
      .update(inventoryLot)
      .set({ heldAt: null, heldBy: null, heldQuantity: null, holdReason: null })
      .where(eq(inventoryLot.id, lot.id));
    await this.record(
      [{ ingredientId: lot.ingredientId, quantity }],
      {
        ...options,
        lotHold: true,
        returnableLots: new Map([
          [lot.ingredientId, [{ lotId: lot.id, quantity: toMilli(quantity) }]],
        ]),
      },
      tx,
    );
  }

  async holdReturnedLots(lotIds: string[], tx: Tx): Promise<void> {
    if (!lotIds.length) return;
    const returned = await tx
      .select()
      .from(inventoryLot)
      .where(
        and(
          inArray(inventoryLot.id, lotIds),
          isNotNull(inventoryLot.heldAt),
          gt(inventoryLot.remaining, '0'),
        ),
      )
      .orderBy(asc(inventoryLot.ingredientId), asc(inventoryLot.id));

    for (const {
      holdReason,
      id,
      ingredientId,
      organizationId,
      remaining,
    } of returned) {
      await this.record(
        [{ ingredientId, quantity: -Number(remaining) }],
        { drawnLotId: id, lotHold: true, note: holdReason, organizationId },
        tx,
      );
      await tx
        .update(inventoryLot)
        .set({ heldQuantity: sql`${inventoryLot.heldQuantity} + ${remaining}` })
        .where(eq(inventoryLot.id, id));
    }
  }

  async findMenuItems(ingredientId: string): Promise<IngredientMenuItemDto[]> {
    const { rows } = await this.db.execute<{
      type: 'menuItem' | 'modifier';
      id: string;
      name: LocalizedText;
      menuId: string;
      menuName: LocalizedText;
    }>(sql`
      SELECT
        CASE WHEN ${recipe.menuItemId} IS NOT NULL THEN 'menuItem' ELSE 'modifier' END AS type,
        COALESCE(${recipe.menuItemId}, ${modifier.catalogModifierId}) AS id,
        COALESCE(${catalogItem.name}, ${catalogModifier.displayName}) AS name,
        ${menu.id} AS "menuId",
        ${menu.name} AS "menuName"
      FROM ${recipe}
      LEFT JOIN ${menuItem} ON ${menuItem.id} = ${recipe.menuItemId}
      LEFT JOIN ${catalogItem} ON ${catalogItem.id} = ${menuItem.catalogItemId}
      LEFT JOIN ${modifier} ON ${modifier.id} = ${recipe.modifierId}
      LEFT JOIN ${catalogModifier} ON ${catalogModifier.id} = ${modifier.catalogModifierId}
      JOIN ${menu} ON ${menu.id} = COALESCE(${menuItem.menuId}, ${modifier.menuId})
      WHERE COALESCE(${catalogItem.id}, ${catalogModifier.id}) IS NOT NULL
        AND ${recipe.id} IN (
          SELECT ${recipeIngredient.recipeId} FROM ${recipeIngredient}
          WHERE ${recipeIngredient.ingredientId} = ${ingredientId}
            OR ${recipeIngredient.ingredientId} IN (
              SELECT sourced.id FROM ${ingredient} AS sourced
              JOIN recipe_ingredient AS source_line ON source_line.recipe_id = sourced.recipe_id
              WHERE source_line.ingredient_id = ${ingredientId}
            )
        )
      ORDER BY ${recipe.modifierId} IS NOT NULL, ${catalogItem.sortOrder}, ${recipe.id}
    `);

    return rows;
  }

  async openPackage(
    ingredientId: string,
    openedBy: string,
    now = new Date(),
  ): Promise<OpenedLotResponseDto> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({
          eligibleQuantity: ingredient.eligibleQuantity,
          eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
          openedShelfLifeDays: ingredient.openedShelfLifeDays,
          recipeId: ingredient.recipeId,
          unlimitedStock: ingredient.unlimitedStock,
        })
        .from(ingredient)
        .where(eq(ingredient.id, ingredientId))
        .for('update');
      if (!found) throw notFoundError('ingredientNotFound');
      if (found.recipeId)
        throw badRequestError('openedShelfLifeDaysOnSourcedIngredient');
      if (found.unlimitedStock) throw badRequestError('unlimitedStockOpen');
      if (found.openedShelfLifeDays === null)
        throw badRequestError('openedShelfLifeDaysMissing');
      const packageBaseQuantity = baseQuantityOf(found);
      if (!packageBaseQuantity) throw badRequestError('openPackageMissing');

      const [lot] = await tx
        .select()
        .from(inventoryLot)
        .where(
          and(
            eq(inventoryLot.ingredientId, ingredientId),
            sql`${inventoryLot.remaining} > 0`,
            isNull(inventoryLot.openedAt),
            or(
              isNull(inventoryLot.expiresOn),
              gte(inventoryLot.expiresOn, platformDateString(now)),
            ),
          ),
        )
        .orderBy(...LOT_CONSUMPTION_ORDER)
        .limit(1)
        .for('update');
      if (!lot) throw badRequestError('noUnopenedLot');

      const openedExpiresOn = expiryDateOf(now, found.openedShelfLifeDays)!;
      const opened = {
        expiresOn:
          lot.expiresOn && lot.expiresOn < openedExpiresOn
            ? lot.expiresOn
            : openedExpiresOn,
        openedAt: now,
        openedBy,
      };
      const packageMilli = toMilli(packageBaseQuantity);
      const remainingMilli = toMilli(lot.remaining);

      if (remainingMilli <= packageMilli) {
        const [updated] = await tx
          .update(inventoryLot)
          .set(opened)
          .where(eq(inventoryLot.id, lot.id))
          .returning();
        return toOpenedLot(updated);
      }

      await tx
        .update(inventoryLot)
        .set({
          quantity: fromMilli(toMilli(lot.quantity) - packageMilli),
          remaining: fromMilli(remainingMilli - packageMilli),
        })
        .where(eq(inventoryLot.id, lot.id));
      const [created] = await tx
        .insert(inventoryLot)
        .values({
          ...opened,
          id: randomUUID(),
          ingredientId: lot.ingredientId,
          organizationId: lot.organizationId,
          productionBatchId: lot.productionBatchId,
          quantity: fromMilli(packageMilli),
          receiptId: lot.receiptId,
          remaining: fromMilli(packageMilli),
          transactionId: lot.transactionId,
          unitCost: lot.unitCost,
        })
        .returning();
      return toOpenedLot(created);
    });
  }

  async wasteExpiredLots(now = new Date()): Promise<string[]> {
    const expiredBefore = platformDateString(now);
    const expiredLot = and(
      lt(inventoryLot.expiresOn, expiredBefore),
      sql`${inventoryLot.remaining} > 0`,
    );
    const organizations = await this.db
      .selectDistinct({ id: inventoryLot.organizationId })
      .from(inventoryLot)
      .innerJoin(ingredient, eq(ingredient.id, inventoryLot.ingredientId))
      .where(and(expiredLot, eq(ingredient.unlimitedStock, false)))
      .orderBy(asc(inventoryLot.organizationId));

    const wasted: string[] = [];
    for (const { id: organizationId } of organizations) {
      try {
        const lowStock = await this.db.transaction(async (tx) => {
          const ingredients = await tx
            .select({ id: ingredient.id, unitPrice: unitPriceSql })
            .from(ingredient)
            .where(
              and(
                eq(ingredient.organizationId, organizationId),
                eq(ingredient.unlimitedStock, false),
                inArray(
                  ingredient.id,
                  tx
                    .select({ id: inventoryLot.ingredientId })
                    .from(inventoryLot)
                    .where(expiredLot),
                ),
              ),
            )
            .orderBy(asc(ingredient.id))
            .for('update');
          if (!ingredients.length) return null;

          const expired = await tx
            .select({
              ingredientId: inventoryLot.ingredientId,
              quantity: sql<string>`sum(${inventoryLot.remaining})`,
            })
            .from(inventoryLot)
            .where(
              and(
                expiredLot,
                inArray(
                  inventoryLot.ingredientId,
                  ingredients.map(({ id }) => id),
                ),
              ),
            )
            .groupBy(inventoryLot.ingredientId)
            .orderBy(asc(inventoryLot.ingredientId));

          const { created, lowStock } = await this.record(
            expired.map(({ ingredientId, quantity }) => ({
              ingredientId,
              quantity: -Number(quantity),
              unitCost:
                ingredients
                  .find(({ id }) => id === ingredientId)
                  ?.unitPrice?.toString() ?? null,
            })),
            { organizationId, wasteReason: 'expired' },
            tx,
          );

          return created.length ? lowStock : null;
        });
        if (!lowStock) continue;

        this.notifyLowStock(organizationId, lowStock);
        wasted.push(organizationId);
      } catch (error) {
        this.logger.error(
          `Failed to waste expired lots of organization ${organizationId}`,
          error,
        );
      }
    }

    return wasted;
  }

  async wasteProduct(
    organizationId: string,
    dto: CreateProductWasteDto,
    canReadPurchasing = true,
    createdBy?: string,
    idempotencyKey: string | null = null,
  ): Promise<InventoryTransactionWithShortfallsResponseDto[]> {
    const { menuItemId, modifierIds = [], note, servings, wasteReason } = dto;
    const { lowStock, response } = await this.submitOnce(
      organizationId,
      idempotencyKey,
      { action: 'productWaste', ...dto },
      async (tx) => {
        const [item] = await tx
          .select({ id: menuItem.id })
          .from(menuItem)
          .innerJoin(menu, eq(menu.id, menuItem.menuId))
          .where(
            and(
              eq(menuItem.id, menuItemId),
              eq(menu.organizationId, organizationId),
            ),
          );
        if (!item) throw menuNotFoundError('menuItemNotFound');

        // 選項 id 是目錄 id（與點餐菜單相同），食譜掛在本店覆寫列上；
        // 沒有覆寫列的目錄選項沒有食譜，不展開
        const storeModifierIdOf = await loadStoreModifierIds(
          tx,
          organizationId,
          modifierIds,
        );
        const unlisted = modifierIds.filter((id) => !storeModifierIdOf.has(id));
        if (unlisted.length) {
          const found = await tx
            .select({ id: catalogModifier.id })
            .from(catalogModifier)
            .innerJoin(
              catalogModifierGroup,
              eq(
                catalogModifierGroup.id,
                catalogModifier.catalogModifierGroupId,
              ),
            )
            .where(
              and(
                inArray(catalogModifier.id, unlisted),
                ownedByStore(
                  catalogModifierGroup.ownerOrganizationId,
                  organizationId,
                ),
              ),
            );
          if (found.length !== unlisted.length)
            throw menuNotFoundError('modifierNotFound');
        }

        const { quantities } = await this.ingredientUsage(
          new Map([[menuItemId, servings]]),
          new Map([...storeModifierIdOf.values()].map((id) => [id, servings])),
          tx,
        );
        if (!quantities.size) throw badRequestError('wasteRecipeMissing');

        const locked = await tx
          .select({
            id: ingredient.id,
            inventoryLevel: ingredient.inventoryLevel,
            name: ingredient.name,
            unitCode: ingredient.unitCode,
            unitPrice: unitPriceSql,
          })
          .from(ingredient)
          .where(inArray(ingredient.id, [...quantities.keys()]))
          .orderBy(asc(ingredient.id))
          .for('update');
        if (locked.length !== quantities.size)
          throw notFoundError('ingredientNotFound');

        const { created, lowStock } = await this.record(
          [...quantities].map(([ingredientId, used]) => ({
            ingredientId,
            quantity: -used,
            unitCost:
              locked
                .find(({ id }) => id === ingredientId)
                ?.unitPrice?.toString() ?? null,
          })),
          {
            createdBy,
            note,
            organizationId,
            wasteBatchId: randomUUID(),
            wasteMenuItemId: menuItemId,
            wasteReason,
            wasteServings: servings,
          },
          tx,
        );

        const balances = await tx
          .select({ id: ingredient.id, balance: ingredient.inventoryLevel })
          .from(ingredient)
          .where(inArray(ingredient.id, [...quantities.keys()]));

        return {
          lowStock,
          response: created.map((wasted) => {
            const material = locked.find(
              ({ id }) => id === wasted.ingredientId,
            )!;
            const shortfall = shortfallOf(
              -Number(wasted.quantity),
              material.inventoryLevel,
            );

            return {
              ...wasted,
              balance: balances.find(({ id }) => id === wasted.ingredientId)!
                .balance,
              confirmationNumber: null,
              orderNumber: null,
              reason: 'waste' as const,
              shortfalls:
                shortfall > QUANTITY_TOLERANCE
                  ? [
                      {
                        id: material.id,
                        name: material.name,
                        unitCode: material.unitCode,
                        shortfall: shortfall.toFixed(3),
                      },
                    ]
                  : [],
            };
          }),
        };
      },
    );

    this.notifyLowStock(organizationId, lowStock);

    return response.map((wasted) => withoutUnitCost(wasted, canReadPurchasing));
  }

  async receive(
    organizationId: string,
    dto: CreateInventoryReceiptDto,
    idempotencyKey: string | null,
    canReadPurchasing = true,
    createdBy?: string,
    canUpdatePurchasing = true,
    canUpdateInventory = true,
  ): Promise<InventoryReceiptResponseDto> {
    const idempotencyFingerprint = idempotencyKey
      ? createHash('sha256').update(JSON.stringify(dto)).digest('hex')
      : null;
    const findReplay = async (db: Pick<DrizzleDB, 'select'> = this.db) => {
      if (!idempotencyKey) return undefined;
      const [existing] = await db
        .select({
          id: inventoryReceipt.id,
          idempotencyFingerprint: inventoryReceipt.idempotencyFingerprint,
        })
        .from(inventoryReceipt)
        .where(
          and(
            eq(inventoryReceipt.organizationId, organizationId),
            eq(inventoryReceipt.idempotencyKey, idempotencyKey),
          ),
        );
      if (
        existing &&
        existing.idempotencyFingerprint !== idempotencyFingerprint
      )
        throw conflictError('idempotencyConflict');
      return existing;
    };

    const replayed = await findReplay();
    if (replayed)
      return this.findReceipt(organizationId, replayed.id, canReadPurchasing);

    const { items, note, purchaseOrderId, receivedAt } = dto;
    if (
      items.some(
        ({ packages, quantity }) => (packages == null) === (quantity == null),
      )
    )
      throw badRequestError('receiptQuantityRequired');
    if (purchaseOrderId && !canUpdatePurchasing) throw accessForbiddenError();
    if (items.some(({ price }) => price != null) && !canUpdateInventory)
      throw accessForbiddenError();

    const receiptId = await this.db.transaction(async (tx) => {
      let supplierId = dto.supplierId;
      if (purchaseOrderId) {
        const [order] = await tx
          .select({
            status: purchaseOrder.status,
            supplierId: purchaseOrder.supplierId,
          })
          .from(purchaseOrder)
          .where(
            and(
              eq(purchaseOrder.id, purchaseOrderId),
              eq(purchaseOrder.organizationId, organizationId),
            ),
          )
          .for('update');
        if (!order) throw notFoundError('purchaseOrderNotFound');
        if (await findReplay(tx)) return null;
        if (!RECEIVABLE_STATUSES.includes(order.status))
          throw conflictError('purchaseOrderNotReceivable');
        if (supplierId !== undefined && supplierId !== order.supplierId)
          throw badRequestError('receiptSupplierMismatch');
        supplierId = order.supplierId ?? undefined;
      }

      if (supplierId) {
        const [found] = await tx
          .select({ id: supplier.id })
          .from(supplier)
          .where(
            and(
              eq(supplier.id, supplierId),
              eq(supplier.organizationId, organizationId),
            ),
          )
          .for('key share');
        if (!found) throw notFoundError('supplierNotFound');
      }

      const specs = await tx
        .select({
          id: ingredient.id,
          eligibleQuantity: ingredient.eligibleQuantity,
          eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
          recipeId: ingredient.recipeId,
          shelfLifeDays: ingredient.shelfLifeDays,
          supplierId: ingredient.supplierId,
          unitPrice: unitPriceSql,
        })
        .from(ingredient)
        .where(
          and(
            inArray(
              ingredient.id,
              items.map(({ ingredientId }) => ingredientId),
            ),
            eq(ingredient.organizationId, organizationId),
          ),
        )
        .orderBy(asc(ingredient.id))
        .for('update');

      const receivedAtDate = receivedAt ? new Date(receivedAt) : new Date();
      const entries = items.map(
        ({
          expiresOn,
          ingredientId,
          packages,
          price,
          quantity,
          supplierLotNumber,
        }) => {
          const spec = specs.find(({ id }) => id === ingredientId);
          if (!spec) throw notFoundError('ingredientNotFound');
          if (spec.recipeId) throw badRequestError('receiptSourcedIngredient');

          const packageBaseQuantity = baseQuantityOf(spec);
          if (packages != null && !packageBaseQuantity)
            throw badRequestError('receiptPackageMissing');
          if (price != null && !packageBaseQuantity)
            throw badRequestError('packageRequired');
          if (price != null && spec.supplierId !== (supplierId ?? null))
            throw badRequestError('receiptPriceSupplierMismatch');
          const unitPrice =
            price != null
              ? unitPriceOfQuote({ ...spec, price })
              : spec.unitPrice;

          return {
            expiresOn:
              expiresOn ?? expiryDateOf(receivedAtDate, spec.shelfLifeDays),
            ingredientId,
            quantity: Number(
              (packages != null
                ? Number(packages) * packageBaseQuantity!
                : Number(quantity)
              ).toFixed(3),
            ),
            supplierLotNumber: supplierLotNumber || null,
            unitCost: unitPrice?.toString() ?? null,
          };
        },
      );

      const [receipt] = await tx
        .insert(inventoryReceipt)
        .values({
          id: randomUUID(),
          createdBy,
          idempotencyFingerprint,
          idempotencyKey,
          note,
          organizationId,
          purchaseOrderId,
          receivedAt: receivedAtDate,
          supplierId,
        })
        .onConflictDoNothing({
          target: [
            inventoryReceipt.organizationId,
            inventoryReceipt.idempotencyKey,
          ],
        })
        .returning({ id: inventoryReceipt.id });
      if (!receipt) return null;

      for (const { ingredientId, price } of items) {
        if (price == null) continue;
        const [row] = await tx
          .update(ingredient)
          .set({ price })
          .where(eq(ingredient.id, ingredientId))
          .returning();
        await this.ingredientPriceHistoryService.record(tx, row, createdBy);
      }

      await this.record(
        entries,
        { createdBy, organizationId, receiptId: receipt.id },
        tx,
      );

      if (purchaseOrderId)
        await tx
          .update(purchaseOrder)
          .set({ status: await receivedStatusOf(tx, purchaseOrderId) })
          .where(eq(purchaseOrder.id, purchaseOrderId));

      return receipt.id;
    });

    return this.findReceipt(
      organizationId,
      receiptId ?? (await findReplay())!.id,
      canReadPurchasing,
    );
  }

  async findAllReceipts(
    organizationId: string,
    query: InventoryReceiptPaginationQueryDto = {},
    canReadPurchasing = true,
  ): Promise<InventoryReceiptListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      since,
      sortBy,
      sortDirection = 'desc',
      supplierId,
      unbilled,
      until,
    } = query;

    if (
      !canReadPurchasing &&
      (supplierId ||
        unbilled ||
        [sortBy, filterField].some(
          (field) =>
            field && INVENTORY_RECEIPT_PURCHASING_FIELDS.includes(field),
        ))
    )
      throw accessForbiddenError();

    const inReceipt = eq(inventoryTransaction.receiptId, inventoryReceipt.id);
    const itemCount =
      sql<number>`(select count(*) from ${inventoryTransaction} where ${inReceipt})`.mapWith(
        Number,
      );
    const supplierName = sql`(select ${supplier.name} from ${supplier} where ${supplier.id} = ${inventoryReceipt.supplierId})`;

    const fieldMap: Record<string, Column | SQL> = {
      supplierName,
      note: inventoryReceipt.note,
      itemCount,
      totalCost: receiptTotalCost,
      receivedAt: inventoryReceipt.receivedAt,
      createdAt: inventoryReceipt.createdAt,
      invoiceMissing: receiptInvoiceMissing,
    };

    const tiebreakers = [
      orderByDirection(inventoryReceipt.receivedAt, sortDirection),
      orderByDirection(inventoryReceipt.id, sortDirection),
    ];
    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            INVENTORY_RECEIPT_SORT_NULLS[sortBy],
          ),
          ...tiebreakers,
        ]
      : tiebreakers;

    const where = and(
      eq(inventoryReceipt.organizationId, organizationId),
      supplierId ? eq(inventoryReceipt.supplierId, supplierId) : undefined,
      unbilled ? isNull(inventoryReceipt.supplierBillId) : undefined,
      since ? gte(inventoryReceipt.receivedAt, new Date(since)) : undefined,
      until ? lt(inventoryReceipt.receivedAt, new Date(until)) : undefined,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            INVENTORY_RECEIPT_STRING_FILTER_FIELDS,
            INVENTORY_RECEIPT_DATE_FILTER_FIELDS,
            [],
            INVENTORY_RECEIPT_NUMBER_FILTER_FIELDS,
            [],
            [],
            INVENTORY_RECEIPT_BOOLEAN_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ...(canReadPurchasing
            ? [ilike(supplierName, `%${escapeLike(value)}%`)]
            : []),
          ilike(inventoryReceipt.note, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(inventoryReceipt.receivedAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({
          ...RECEIPT_COLUMNS,
          itemCount,
          totalCost: receiptTotalCost,
        })
        .from(inventoryReceipt)
        .leftJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .where(where)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(inventoryReceipt).where(where),
    ]);

    return {
      data: rows.map((row) =>
        canReadPurchasing
          ? row
          : {
              ...row,
              invoiceMissing: undefined,
              purchaseOrderId: undefined,
              supplierBillId: undefined,
              supplierId: undefined,
              supplierName: undefined,
              totalCost: undefined,
            },
      ),
      total,
    };
  }

  async findReceiptSuggestions(
    organizationId: string,
    supplierId: string,
  ): Promise<InventoryReceiptSuggestionDto[]> {
    const rows = await this.db
      .select({
        id: ingredient.id,
        eligibleQuantity: ingredient.eligibleQuantity,
        eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
        inventoryLevel: ingredient.inventoryLevel,
        inventoryLevelUnitText: ingredient.inventoryLevelUnitText,
        lowStockThreshold: ingredient.lowStockThreshold,
        name: ingredient.name,
        price: ingredient.price,
        unitCode: ingredient.unitCode,
        unitPrice: unitPriceSql,
      })
      .from(ingredient)
      .where(
        and(
          eq(ingredient.organizationId, organizationId),
          eq(ingredient.supplierId, supplierId),
          isNull(ingredient.recipeId),
          lowStockSql,
        ),
      )
      .orderBy(asc(ingredient.sortOrder), asc(ingredient.id));

    return rows.map(
      ({
        eligibleQuantity,
        eligibleQuantityUnitCode,
        price,
        unitPrice,
        ...row
      }) => ({
        ...row,
        ...pricingOf(
          { eligibleQuantity, eligibleQuantityUnitCode, price },
          unitPrice,
        ),
      }),
    );
  }

  findBusinessDay(organizationId: string): Promise<BusinessDayInfo> {
    return loadBusinessDayInfo(this.db, organizationId, Date.now());
  }

  async findBatchSuggestions(
    organizationId: string,
  ): Promise<BatchSuggestionDto[]> {
    const ingredients = await this.db
      .select({
        id: ingredient.id,
        name: ingredient.name,
        unitCode: ingredient.unitCode,
        inventoryLevel: ingredient.inventoryLevel,
        createdAt: ingredient.createdAt,
        recipeYieldQuantity: recipe.recipeYieldQuantity,
        recipeYieldUnitCode: recipe.recipeYieldUnitCode,
      })
      .from(ingredient)
      .innerJoin(recipe, eq(recipe.id, ingredient.recipeId))
      .where(
        and(
          eq(ingredient.organizationId, organizationId),
          eq(ingredient.unlimitedStock, false),
        ),
      )
      .orderBy(asc(ingredient.sortOrder), asc(ingredient.id));
    if (!ingredients.length) return [];

    const now = Date.now();
    const calendar = await loadOpeningCalendar(
      this.db,
      organizationId,
      now - (SAMPLE_WEEKS * 7 + 1) * DAY_MS,
      now,
    );
    const today = businessDayOf(calendar).of(now);
    const todayNumber = Date.parse(today) / DAY_MS;
    const samples = sameWeekdayWindows(calendar, todayNumber);
    const windows = [
      ...samples,
      { start: calendar.businessDayStart(todayNumber), end: now },
    ];
    const usages = await this.db
      .select({
        ingredientId: inventoryTransaction.ingredientId,
        usage: sql<number[]>`array[${sql.join(
          windows.map(
            ({ start, end }) =>
              sql`coalesce(-sum(${inventoryTransaction.quantity}) filter (
                where ${inventoryTransaction.createdAt} >= ${utcTimestampParam(new Date(start))}
                  and ${inventoryTransaction.createdAt} < ${utcTimestampParam(new Date(end))}
              ), 0)`,
          ),
          sql`, `,
        )}]::float8[]`,
      })
      .from(inventoryTransaction)
      .where(
        and(
          eq(inventoryTransaction.organizationId, organizationId),
          or(
            isNotNull(inventoryTransaction.orderId),
            and(
              isNotNull(inventoryTransaction.productionBatchId),
              lt(inventoryTransaction.quantity, '0'),
            ),
          ),
          inArray(
            inventoryTransaction.ingredientId,
            ingredients.map(({ id }) => id),
          ),
          gte(
            inventoryTransaction.createdAt,
            utcTimestampParam(
              new Date(Math.min(...windows.map(({ start }) => start))),
            ),
          ),
          lt(inventoryTransaction.createdAt, utcTimestampParam(new Date(now))),
        ),
      )
      .groupBy(inventoryTransaction.ingredientId);
    const usageByIngredient = new Map(
      usages.map(({ ingredientId, usage }) => [
        ingredientId,
        usage.map(Number),
      ]),
    );
    const expiredLots = await this.db
      .select({
        ingredientId: inventoryLot.ingredientId,
        remaining: sql<string>`sum(${inventoryLot.remaining})`,
      })
      .from(inventoryLot)
      .where(
        and(
          inArray(
            inventoryLot.ingredientId,
            ingredients.map(({ id }) => id),
          ),
          lt(inventoryLot.expiresOn, platformDateString(new Date(now))),
          sql`${inventoryLot.remaining} > 0`,
        ),
      )
      .groupBy(inventoryLot.ingredientId);
    const expiredByIngredient = new Map(
      expiredLots.map(({ ingredientId, remaining }) => [
        ingredientId,
        Number(remaining),
      ]),
    );

    const caps = await this.loadDailyLimitCaps(
      ingredients.map(({ id }) => id),
      today,
    );

    return ingredients.map(
      ({ id, createdAt, recipeYieldQuantity, recipeYieldUnitCode, ...row }) => {
        const usage = usageByIngredient.get(id) ?? windows.map(() => 0);
        const dailyLimitCap = caps.get(id) ?? null;
        const usedToday = usage[samples.length];
        const expiredQuantity = expiredByIngredient.get(id) ?? 0;
        const yieldQuantity =
          (recipeYieldQuantity &&
            recipeYieldUnitCode &&
            Number(recipeYieldQuantity) * UNIT_FACTORS[recipeYieldUnitCode]) ||
          null;

        return {
          ingredientId: id,
          ...row,
          usedToday,
          expiredQuantity,
          yieldQuantity,
          dailyLimitCap,
          ...suggestBatches({
            openToday: calendar.isOpenOn(todayNumber),
            samples: samples.map(({ start }, index) => ({
              start,
              usage: usage[index],
            })),
            createdAt: createdAt.getTime(),
            usedToday,
            inventoryLevel: Number(row.inventoryLevel),
            expiredQuantity,
            yieldQuantity,
            dailyLimitCap,
          }),
        };
      },
    );
  }

  private async loadDailyLimitCaps(
    ingredientIds: string[],
    today: string,
  ): Promise<Map<string, number | null>> {
    const consumers = await this.db
      .select({
        ingredientId: recipeIngredient.ingredientId,
        requiredQuantity: recipeIngredient.requiredQuantity,
        recipeYield: recipe.recipeYield,
        menuItemId: recipe.menuItemId,
        uncapped: sql<boolean>`(${recipe.modifierId} is not null
          or exists (select 1 from ${ingredient} where ${ingredient.recipeId} = ${recipe.id})
          or exists (select 1 from ${takeawayPackaging} where ${takeawayPackaging.recipeId} = ${recipe.id}))`,
      })
      .from(recipeIngredient)
      .innerJoin(recipe, eq(recipe.id, recipeIngredient.recipeId))
      .where(
        and(
          inArray(recipeIngredient.ingredientId, ingredientIds),
          gt(recipeIngredient.requiredQuantity, '0'),
        ),
      );
    const menuItemIds = [
      ...new Set(
        consumers.flatMap(({ menuItemId }) => (menuItemId ? [menuItemId] : [])),
      ),
    ];
    const offers = menuItemIds.length
      ? await this.db
          .select({
            menuItemId: offer.menuItemId,
            dailyLimit: offer.dailyLimit,
            dailyLimitResetOn: offer.dailyLimitResetOn,
            inventoryLevel: offer.inventoryLevel,
          })
          .from(offer)
          .where(inArray(offer.menuItemId, menuItemIds))
          .orderBy(asc(offer.createdAt), asc(offer.id))
      : [];
    const offerByMenuItemId = new Map<string, (typeof offers)[number]>();
    for (const row of offers)
      if (row.menuItemId && !offerByMenuItemId.has(row.menuItemId))
        offerByMenuItemId.set(row.menuItemId, row);

    const remainingServingsOf = (menuItemId: string) => {
      const found = offerByMenuItemId.get(menuItemId);
      if (!found || found.dailyLimit === null) return null;
      const remaining = found.inventoryLevel?.value;

      return found.dailyLimitResetOn !== null &&
        found.dailyLimitResetOn >= today &&
        typeof remaining === 'number'
        ? remaining
        : found.dailyLimit;
    };

    return dailyLimitCaps(
      consumers.flatMap(
        ({
          ingredientId,
          requiredQuantity,
          recipeYield,
          menuItemId,
          uncapped,
        }) =>
          uncapped
            ? [{ ingredientId, perServing: 0, remainingServings: null }]
            : menuItemId
              ? [
                  {
                    ingredientId,
                    perServing: Number(requiredQuantity) / recipeYield,
                    remainingServings: remainingServingsOf(menuItemId),
                  },
                ]
              : [],
      ),
    );
  }

  async findReceipt(
    organizationId: string,
    receiptId: string,
    canReadPurchasing: boolean,
  ): Promise<InventoryReceiptResponseDto> {
    const inReceipt = eq(inventoryTransaction.receiptId, receiptId);
    const ledger = this.db
      .select({
        id: inventoryTransaction.id,
        balance: sql<string>`sum(${inventoryTransaction.quantity}) over (
          partition by ${inventoryTransaction.ingredientId}
          order by ${inventoryTransaction.createdAt}, ${inventoryTransaction.id}
        )`.as('balance'),
      })
      .from(inventoryTransaction)
      .where(
        inArray(
          inventoryTransaction.ingredientId,
          this.db
            .select({ id: inventoryTransaction.ingredientId })
            .from(inventoryTransaction)
            .where(inReceipt),
        ),
      )
      .as('ledger');

    const [[receipt], rows] = await Promise.all([
      this.db
        .select({
          ...RECEIPT_COLUMNS,
          totalCost: receiptTotalCost,
          createdByName: user.name,
          createdByEmail: user.email,
        })
        .from(inventoryReceipt)
        .leftJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .leftJoin(user, eq(user.id, inventoryReceipt.createdBy))
        .where(
          and(
            eq(inventoryReceipt.id, receiptId),
            eq(inventoryReceipt.organizationId, organizationId),
          ),
        ),
      this.db
        .select({
          inventoryTransaction,
          balance: ledger.balance,
          ingredientName: ingredient.name,
          unitCode: ingredient.unitCode,
          subtotal: receiptLineCost,
        })
        .from(inventoryTransaction)
        .innerJoin(ledger, eq(ledger.id, inventoryTransaction.id))
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransaction.ingredientId),
        )
        .where(inReceipt)
        .orderBy(
          asc(inventoryTransaction.createdAt),
          asc(inventoryTransaction.id),
        ),
    ]);

    if (!receipt) throw notFoundError('receiptNotFound');

    return {
      ...receipt,
      ...(!canReadPurchasing && {
        invoiceMissing: undefined,
        purchaseOrderId: undefined,
        supplierBillId: undefined,
        supplierId: undefined,
        supplierName: undefined,
        totalCost: undefined,
      }),
      inventoryTransactions: rows.map(
        ({ ingredientName, unitCode, subtotal, ...row }) => ({
          ...this.toLedgerRow(canReadPurchasing)({
            ...row,
            confirmationNumber: null,
            orderNumber: null,
            reason: 'receive',
          }),
          ...(canReadPurchasing && { subtotal }),
          ingredientName,
          unitCode,
        }),
      ),
    };
  }

  async consume(
    orderId: string,
    tx: Tx,
    { enforceStock = false }: { enforceStock?: boolean } = {},
  ): Promise<{
    lowStock: LowStockReachedEvent['ingredients'];
    offerStockChanged: boolean;
  }> {
    const [placed] = await tx
      .select({ sellerId: order.sellerId })
      .from(order)
      .where(eq(order.id, orderId));
    if (!placed?.sellerId) return { lowStock: [], offerStockChanged: false };

    const items = await tx
      .select({
        addOns: orderItem.addOns,
        cupSeal: orderItem.cupSeal,
        menuItemId: orderItem.menuItemId,
        modifiers: orderItem.modifiers,
        orderQuantity: orderItem.orderQuantity,
        servingTemperatureLevel: orderItem.servingTemperatureLevel,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, orderId));

    const servingsByMenuItemId = new Map<string, number>();
    // 快照的選項 id 是目錄 id；庫存與食譜掛在本店覆寫列上，先換成覆寫列 id
    const servingsByCatalogModifierId = modifierServings(items);
    const storeModifierIdOf = await loadStoreModifierIds(
      tx,
      placed.sellerId,
      servingsByCatalogModifierId.keys(),
    );
    const servingsByModifierId = new Map(
      [...storeModifierIdOf].map(([catalogModifierId, modifierId]) => [
        modifierId,
        servingsByCatalogModifierId.get(catalogModifierId) ?? 0,
      ]),
    );
    const servingsByPackagingKey = new Map<string, number>();
    for (const {
      addOns,
      cupSeal,
      menuItemId,
      modifiers,
      orderQuantity,
      servingTemperatureLevel,
    } of items) {
      for (const id of [
        menuItemId,
        ...(addOns ?? []).map((addOn) => addOn.menuItemId),
      ])
        servingsByMenuItemId.set(
          id,
          (servingsByMenuItemId.get(id) ?? 0) + orderQuantity,
        );
      for (const cup of [
        { cupSeal, menuItemId, modifiers, servingTemperatureLevel },
        ...(addOns ?? []),
      ]) {
        const key = takeawayPackagingKey(cup);
        if (!key) continue;
        servingsByPackagingKey.set(
          key,
          (servingsByPackagingKey.get(key) ?? 0) + orderQuantity,
        );
      }
    }
    if (!servingsByMenuItemId.size)
      return { lowStock: [], offerStockChanged: false };

    const offersHeld = await this.holdOfferStock(
      orderId,
      servingsByMenuItemId,
      enforceStock,
      tx,
    );
    const offerStockChanged =
      (await this.holdStock(
        orderId,
        new Map(
          [...storeModifierIdOf].map(([catalogModifierId, modifierId]) => [
            modifierId,
            {
              servings: servingsByCatalogModifierId.get(catalogModifierId) ?? 0,
              source: { modifierId: catalogModifierId },
            },
          ]),
        ),
        enforceStock,
        tx,
        'modifier',
      )) || offersHeld;

    const servingsByPackagingRecipeId = new Map<string, number>();
    if (servingsByPackagingKey.size)
      for (const row of await tx
        .select({
          cupSeal: takeawayPackaging.cupSeal,
          cupSize: takeawayPackaging.cupSize,
          recipeId: takeawayPackaging.recipeId,
          servingTemperature: takeawayPackaging.servingTemperature,
        })
        .from(takeawayPackaging)
        .where(eq(takeawayPackaging.organizationId, placed.sellerId))) {
        const servings = servingsByPackagingKey.get(packagingKey(row));
        if (!servings) continue;
        servingsByPackagingRecipeId.set(
          row.recipeId,
          (servingsByPackagingRecipeId.get(row.recipeId) ?? 0) + servings,
        );
      }

    const { quantities } = await this.ingredientUsage(
      servingsByMenuItemId,
      servingsByModifierId,
      tx,
      servingsByPackagingRecipeId,
    );

    const { lowStock } = await this.record(
      [...quantities].map(([ingredientId, used]) => ({
        ingredientId,
        quantity: -used,
      })),
      {
        orderId,
        organizationId: placed.sellerId,
      },
      tx,
    );

    return { lowStock, offerStockChanged };
  }

  private async ingredientUsage(
    servingsByMenuItemId: Map<string, number>,
    servingsByModifierId: Map<string, number>,
    tx: Tx,
    servingsByPackagingRecipeId = new Map<string, number>(),
  ): Promise<{ quantities: Map<string, number> }> {
    const quantities = new Map<string, number>();

    const recipes = await tx
      .select({
        id: recipe.id,
        menuItemId: recipe.menuItemId,
        modifierId: recipe.modifierId,
        recipeYield: recipe.recipeYield,
      })
      .from(recipe)
      .where(
        or(
          inArray(recipe.menuItemId, [...servingsByMenuItemId.keys()]),
          inArray(recipe.modifierId, [...servingsByModifierId.keys()]),
          inArray(recipe.id, [...servingsByPackagingRecipeId.keys()]),
        ),
      )
      .orderBy(asc(recipe.menuItemId), asc(recipe.modifierId));
    if (!recipes.length) return { quantities };

    const materials = await tx
      .select({
        ingredientId: recipeIngredient.ingredientId,
        recipeId: recipeIngredient.recipeId,
        requiredQuantity: recipeIngredient.requiredQuantity,
      })
      .from(recipeIngredient)
      .innerJoin(ingredient, eq(ingredient.id, recipeIngredient.ingredientId))
      .where(
        and(
          inArray(
            recipeIngredient.recipeId,
            recipes.map(({ id }) => id),
          ),
          eq(ingredient.unlimitedStock, false),
        ),
      );

    for (const { id, menuItemId, modifierId, recipeYield } of recipes) {
      const servings =
        ((menuItemId
          ? servingsByMenuItemId.get(menuItemId)
          : modifierId && servingsByModifierId.get(modifierId)) || 0) +
        (servingsByPackagingRecipeId.get(id) ?? 0);

      for (const material of materials.filter(
        ({ recipeId }) => recipeId === id,
      )) {
        const used =
          (Number(material.requiredQuantity) / recipeYield) * servings;
        quantities.set(
          material.ingredientId,
          (quantities.get(material.ingredientId) ?? 0) + used,
        );
      }
    }

    return { quantities };
  }

  async restoreAll(orderId: string, tx: Tx): Promise<boolean> {
    const offerStockChanged = await this.releaseStock(orderId, tx);

    const rows = await tx
      .select({
        ingredientId: inventoryTransaction.ingredientId,
        organizationId: inventoryTransaction.organizationId,
        quantity: inventoryTransaction.quantity,
      })
      .from(inventoryTransaction)
      .where(eq(inventoryTransaction.orderId, orderId));

    const net = new Map<string, number>();
    for (const { ingredientId, quantity } of rows) {
      net.set(ingredientId, (net.get(ingredientId) ?? 0) + Number(quantity));
    }

    const entries = [...net]
      .filter(([, quantity]) => quantity < 0)
      .map(([ingredientId, quantity]) => ({
        ingredientId,
        quantity: -quantity,
      }));
    if (!entries.length) return offerStockChanged;

    const allocated = await tx
      .select({
        ingredientId: inventoryLot.ingredientId,
        lotId: inventoryLotAllocation.lotId,
        quantity: sql<string>`sum(${inventoryLotAllocation.quantity})`,
      })
      .from(inventoryLotAllocation)
      .innerJoin(
        inventoryTransaction,
        eq(inventoryTransaction.id, inventoryLotAllocation.transactionId),
      )
      .innerJoin(
        inventoryLot,
        eq(inventoryLot.id, inventoryLotAllocation.lotId),
      )
      .where(eq(inventoryTransaction.orderId, orderId))
      .groupBy(
        inventoryLot.ingredientId,
        inventoryLotAllocation.lotId,
        inventoryLot.expiresOn,
        inventoryLot.createdAt,
      )
      .having(sql`sum(${inventoryLotAllocation.quantity}) > 0`)
      .orderBy(
        asc(inventoryLot.expiresOn),
        asc(inventoryLot.createdAt),
        asc(inventoryLotAllocation.lotId),
      );
    const returnableLots = new Map<string, ReturnableLot[]>();
    for (const { ingredientId, lotId, quantity } of allocated)
      returnableLots.set(ingredientId, [
        ...(returnableLots.get(ingredientId) ?? []),
        { lotId, quantity: toMilli(quantity) },
      ]);

    await this.record(
      entries,
      { orderId, organizationId: rows[0].organizationId, returnableLots },
      tx,
    );
    await this.holdReturnedLots(
      allocated.map(({ lotId }) => lotId),
      tx,
    );

    return offerStockChanged;
  }

  async lockHeldStock(orderIds: string[], tx: Tx): Promise<void> {
    const orders = await tx
      .select({
        heldModifierStock: order.heldModifierStock,
        heldOfferStock: order.heldOfferStock,
      })
      .from(order)
      .where(inArray(order.id, orderIds));

    for (const [table, held] of [
      [offer, 'heldOfferStock'],
      [modifier, 'heldModifierStock'],
    ] as const) {
      const ids = [
        ...new Set(orders.flatMap((found) => Object.keys(found[held] ?? {}))),
      ];
      if (ids.length)
        await tx
          .select({ id: table.id })
          .from(table)
          .where(inArray(table.id, ids))
          .orderBy(asc(table.id))
          .for('update');
    }
  }

  private async holdOfferStock(
    orderId: string,
    servingsByMenuItemId: Map<string, number>,
    enforceStock: boolean,
    tx: Tx,
  ): Promise<boolean> {
    const offers = await tx
      .select({ id: offer.id, menuItemId: offer.menuItemId })
      .from(offer)
      .where(inArray(offer.menuItemId, [...servingsByMenuItemId.keys()]))
      .orderBy(asc(offer.createdAt), asc(offer.id));

    const offerIdByMenuItemId = new Map<string, string>();
    for (const { id, menuItemId } of offers)
      if (menuItemId && !offerIdByMenuItemId.has(menuItemId))
        offerIdByMenuItemId.set(menuItemId, id);

    return this.holdStock(
      orderId,
      new Map(
        [...offerIdByMenuItemId].map(([menuItemId, offerId]) => [
          offerId,
          {
            servings: servingsByMenuItemId.get(menuItemId) ?? 0,
            source: { menuItemId },
          },
        ]),
      ),
      enforceStock,
      tx,
      'offer',
    );
  }

  private async holdStock(
    orderId: string,
    servingsById: Map<string, { servings: number; source: StockSource }>,
    enforceStock: boolean,
    tx: Tx,
    kind: 'modifier' | 'offer',
  ): Promise<boolean> {
    if (!servingsById.size) return false;
    const table = kind === 'offer' ? offer : modifier;

    const locked = await tx
      .select({ id: table.id, inventoryLevel: table.inventoryLevel })
      .from(table)
      .where(inArray(table.id, [...servingsById.keys()]))
      .orderBy(asc(table.id))
      .for('update');

    const held: Record<string, number> = {};
    for (const [id, { servings, source }] of servingsById) {
      const inventoryLevel = locked.find(
        (row) => row.id === id,
      )?.inventoryLevel;
      const remaining = inventoryLevel?.value;
      if (typeof remaining !== 'number') continue;

      if (enforceStock && remaining < servings)
        throw new InsufficientStockError(source);

      const taken = Math.min(remaining, servings);
      if (taken <= 0) continue;

      await tx
        .update(table)
        .set({
          inventoryLevel: { ...inventoryLevel, value: remaining - taken },
          updatedAt: new Date(),
        })
        .where(eq(table.id, id));
      held[id] = taken;
    }
    if (!Object.keys(held).length) return false;

    await tx
      .update(order)
      .set(
        kind === 'offer'
          ? { heldOfferStock: held }
          : { heldModifierStock: held },
      )
      .where(eq(order.id, orderId));

    return true;
  }

  private async releaseStock(orderId: string, tx: Tx): Promise<boolean> {
    const [found] = await tx
      .select({
        createdAt: order.createdAt,
        heldModifierStock: order.heldModifierStock,
        heldOfferStock: order.heldOfferStock,
        sellerId: order.sellerId,
      })
      .from(order)
      .where(eq(order.id, orderId))
      .for('update');
    const heldByKind = [
      [offer, found?.heldOfferStock ?? {}],
      [modifier, found?.heldModifierStock ?? {}],
    ] as const;
    if (heldByKind.every(([, held]) => !Object.keys(held).length)) return false;
    const placedAt = found.createdAt.getTime();
    const now = Date.now();
    const businessDay =
      now - placedAt <= 3 * DAY_MS
        ? await loadBusinessDay(tx, found.sellerId, placedAt, now)
        : null;
    const placedToday =
      businessDay !== null && businessDay.of(placedAt) === businessDay.of(now);

    for (const [table, held] of heldByKind) {
      if (!Object.keys(held).length) continue;
      const locked = await tx
        .select({
          dailyLimit: table.dailyLimit,
          id: table.id,
          inventoryLevel: table.inventoryLevel,
        })
        .from(table)
        .where(inArray(table.id, Object.keys(held)))
        .orderBy(asc(table.id))
        .for('update');

      for (const { dailyLimit, id, inventoryLevel } of locked) {
        const remaining = inventoryLevel?.value;
        if (typeof remaining !== 'number') continue;
        if (dailyLimit !== null && !placedToday) continue;

        await tx
          .update(table)
          .set({
            inventoryLevel: {
              ...inventoryLevel,
              value: remaining + (held[id] ?? 0),
            },
            updatedAt: new Date(),
          })
          .where(eq(table.id, id));
      }
    }

    await tx
      .update(order)
      .set({ heldModifierStock: null, heldOfferStock: null })
      .where(eq(order.id, orderId));

    return true;
  }

  async record(
    entries: {
      expiresOn?: string | null;
      ingredientId: string;
      openedAt?: Date | null;
      openedBy?: string | null;
      quantity: number;
      supplierLotNumber?: string | null;
      unitCost?: string | null;
    }[],
    {
      createdBy,
      drawnLotId,
      lotHold,
      productionBatchId,
      note,
      orderId,
      organizationId,
      receiptId,
      returnableLots,
      transferItemId,
      wasteBatchId,
      wasteMenuItemId,
      wasteReason,
      wasteServings,
    }: {
      createdBy?: string;
      drawnLotId?: string;
      lotHold?: boolean;
      productionBatchId?: string;
      note?: string | null;
      orderId?: string;
      organizationId: string;
      receiptId?: string;
      returnableLots?: Map<string, ReturnableLot[]>;
      transferItemId?: string;
      wasteBatchId?: string;
      wasteMenuItemId?: string;
      wasteReason?: WasteReason;
      wasteServings?: number;
    },
    tx: Tx,
  ): Promise<{
    created: InventoryTransaction[];
    lowStock: LowStockReachedEvent['ingredients'];
  }> {
    if (!entries.length) return { created: [], lowStock: [] };

    const locked = await tx
      .select({
        id: ingredient.id,
        inventoryLevel: ingredient.inventoryLevel,
        lowStockThreshold: ingredient.lowStockThreshold,
        name: ingredient.name,
      })
      .from(ingredient)
      .where(
        inArray(
          ingredient.id,
          entries.map(({ ingredientId }) => ingredientId),
        ),
      )
      .orderBy(asc(ingredient.id))
      .for('update');

    const values = entries.map(
      ({ ingredientId, quantity, supplierLotNumber, unitCost }) => ({
        id: randomUUID(),
        createdBy,
        lotHold,
        productionBatchId,
        ingredientId,
        note,
        orderId,
        organizationId,
        quantity: String(quantity),
        receiptId,
        supplierLotNumber,
        transferItemId,
        unitCost,
        wasteBatchId,
        wasteMenuItemId,
        wasteReason,
        wasteServings,
      }),
    );
    const created = await tx
      .insert(inventoryTransaction)
      .values(values)
      .returning();

    const lowStock: LowStockReachedEvent['ingredients'] = [];
    for (const [
      index,
      { expiresOn, ingredientId, openedAt, openedBy, quantity },
    ] of entries.entries()) {
      const [updated] = await tx
        .update(ingredient)
        .set({
          inventoryLevel: sql`${ingredient.inventoryLevel} + ${quantity}`,
        })
        .where(eq(ingredient.id, ingredientId))
        .returning({ inventoryLevel: ingredient.inventoryLevel });

      const before = locked.find(({ id }) => id === ingredientId);
      if (!updated || !before) continue;

      const lotCost = await this.syncLots(
        tx,
        { ...values[index], expiresOn, openedAt, openedBy },
        updated.inventoryLevel,
        returnableLots?.get(ingredientId),
        drawnLotId,
      );
      if (lotCost) {
        const at = created.findIndex(({ id }) => id === values[index].id);
        created[at] = { ...created[at], ...lotCost };
      }

      const level = Number(before.inventoryLevel);
      const nextLevel = Number(updated.inventoryLevel);
      const oversold =
        level >= -QUANTITY_TOLERANCE && nextLevel < -QUANTITY_TOLERANCE;
      const reachedThreshold = reachesThreshold(
        level,
        nextLevel,
        before.lowStockThreshold,
      );

      if (oversold || reachedThreshold)
        lowStock.push({
          id: before.id,
          name: before.name,
          ...(oversold && { oversold }),
        });
    }

    return { created, lowStock };
  }

  private async syncLots(
    tx: Tx,
    source: LotSource,
    inventoryLevel: string,
    returnable: ReturnableLot[] = [],
    drawnLotId?: string,
  ): Promise<Pick<InventoryTransaction, 'unitCost'> | undefined> {
    const lots = await tx
      .select({
        id: inventoryLot.id,
        remaining: inventoryLot.remaining,
        unitCost: inventoryLot.unitCost,
      })
      .from(inventoryLot)
      .where(
        and(
          eq(inventoryLot.ingredientId, source.ingredientId),
          sql`${inventoryLot.remaining} > 0`,
        ),
      )
      .orderBy(
        ...(drawnLotId ? [desc(eq(inventoryLot.id, drawnLotId))] : []),
        ...LOT_CONSUMPTION_ORDER,
      )
      .for('update');
    let excess =
      lots.reduce((sum, { remaining }) => sum + toMilli(remaining), 0) -
      Math.max(0, toMilli(inventoryLevel));
    const allocations: { lotId: string; quantity: number }[] = [];
    let drawnLotsCosted = true;

    for (const { id, remaining, unitCost } of lots) {
      if (excess <= 0) break;
      const taken = Math.min(excess, toMilli(remaining));
      await tx
        .update(inventoryLot)
        .set({ remaining: fromMilli(toMilli(remaining) - taken) })
        .where(eq(inventoryLot.id, id));
      allocations.push({ lotId: id, quantity: taken });
      drawnLotsCosted &&= unitCost !== null;
      excess -= taken;
    }

    for (const { lotId, quantity } of returnable) {
      if (excess >= 0) break;
      const returned = Math.min(-excess, quantity);
      await tx
        .update(inventoryLot)
        .set({
          remaining: sql`${inventoryLot.remaining} + ${fromMilli(returned)}`,
        })
        .where(eq(inventoryLot.id, lotId));
      allocations.push({ lotId, quantity: -returned });
      excess += returned;
    }

    if (allocations.length)
      await tx.insert(inventoryLotAllocation).values(
        allocations.map(({ lotId, quantity }) => ({
          id: randomUUID(),
          lotId,
          quantity: fromMilli(quantity),
          transactionId: source.id,
        })),
      );

    if (excess < 0)
      await tx.insert(inventoryLot).values({
        id: randomUUID(),
        expiresOn: source.expiresOn,
        ingredientId: source.ingredientId,
        openedAt: source.openedAt,
        openedBy: source.openedBy,
        organizationId: source.organizationId,
        productionBatchId: source.productionBatchId,
        quantity: fromMilli(-excess),
        receiptId: source.receiptId,
        remaining: fromMilli(-excess),
        transactionId: source.id,
        unitCost: source.unitCost,
      });

    if (
      Number(source.quantity) >= 0 ||
      !allocations.length ||
      !drawnLotsCosted ||
      toMilli(inventoryLevel) < 0
    )
      return undefined;

    const [{ lotCost }] = await tx
      .select({
        lotCost: sql<string>`round(sum(${inventoryLotAllocation.quantity} * ${inventoryLot.unitCost}) / sum(${inventoryLotAllocation.quantity}), 6)`,
      })
      .from(inventoryLotAllocation)
      .innerJoin(
        inventoryLot,
        eq(inventoryLot.id, inventoryLotAllocation.lotId),
      )
      .where(eq(inventoryLotAllocation.transactionId, source.id));
    const [updated] = await tx
      .update(inventoryTransaction)
      .set({ unitCost: lotCost })
      .where(eq(inventoryTransaction.id, source.id))
      .returning({ unitCost: inventoryTransaction.unitCost });

    return updated;
  }
}
