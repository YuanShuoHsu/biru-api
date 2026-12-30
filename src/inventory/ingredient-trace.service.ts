import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  ilike,
  inArray,
  isNotNull,
  max,
  or,
  sql,
  sum,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  buildLocalizedTextFilterCondition,
  escapeLike,
} from '../common/utils/data-grid-filters.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';

import {
  ingredient,
  inventoryLot,
  inventoryLotAllocation,
  inventoryReceipt,
  inventoryTransaction,
  recipeIngredient,
  supplier,
} from '../db/schema/inventory.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  IngredientLotEntryListDto,
  IngredientLotSearchQueryDto,
  LotTraceQueryDto,
  LotTraceResponseDto,
  LotTraceScope,
  OrderLotTraceResponseDto,
  TracedLotDto,
  TracedOrderDto,
  UntrackedIngredientDto,
} from './dto/ingredient-trace.dto.js';
import { notFoundError } from './inventory-errors.js';
import { QUANTITY_TOLERANCE } from './menu-stock.service.js';
import { loadOrderItemIngredientIds } from './order-item-ingredients.js';
import { sameLotsCondition } from './same-lots.js';
import {
  isTransferIn,
  loadLotTransfers,
  transferredFrom,
} from './transfer-sql.js';

const TRACE_EXPORT_PAGE = 1000;

const consumption = alias(inventoryTransaction, 'consumption');
const receivedAt =
  sql`coalesce(${inventoryReceipt.receivedAt}, ${inventoryTransaction.createdAt}, ${inventoryLot.createdAt})`.mapWith(
    inventoryLot.createdAt,
  );

const LOT_COLUMNS = {
  createdAt: inventoryLot.createdAt,
  expiresOn: inventoryLot.expiresOn,
  heldAt: inventoryLot.heldAt,
  heldQuantity: inventoryLot.heldQuantity,
  id: inventoryLot.id,
  ingredientId: inventoryLot.ingredientId,
  ingredientName: ingredient.name,
  productionBatchId: inventoryLot.productionBatchId,
  quantity: inventoryLot.quantity,
  receivedAt,
  remaining: inventoryLot.remaining,
  supplierLotNumber: inventoryTransaction.supplierLotNumber,
  supplierName: supplier.name,
  transferredFrom,
  unitCode: ingredient.unitCode,
};

type Page = { limit: number; offset: number };

@Injectable()
export class IngredientTraceService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findLotEntries(
    {
      ingredientId,
      limit = 10,
      offset = 0,
      quickFilterValue,
    }: IngredientLotSearchQueryDto = {},
    {
      canReadPurchasing,
      organizationId,
    }: { canReadPurchasing: boolean; organizationId?: string },
  ): Promise<IngredientLotEntryListDto> {
    const lotsOf = eq(inventoryLot.transactionId, inventoryTransaction.id);
    const term = quickFilterValue?.trim();
    const pattern = `%${escapeLike(term ?? '')}%`;
    const where = and(
      organizationId
        ? eq(inventoryTransaction.organizationId, organizationId)
        : undefined,
      ingredientId
        ? eq(inventoryTransaction.ingredientId, ingredientId)
        : undefined,
      gt(inventoryTransaction.quantity, '0'),
      or(
        isNotNull(inventoryTransaction.receiptId),
        isTransferIn,
        exists(
          this.db
            .select({ id: inventoryLot.id })
            .from(inventoryLot)
            .where(lotsOf),
        ),
      ),
      term
        ? or(
            ilike(inventoryTransaction.supplierLotNumber, pattern),
            buildLocalizedTextFilterCondition(
              ingredient.name,
              'contains',
              term,
            ),
            canReadPurchasing ? ilike(supplier.name, pattern) : undefined,
          )
        : undefined,
    );
    const lotSum = (
      column: typeof inventoryLot.heldQuantity | typeof inventoryLot.remaining,
    ) =>
      sql<string>`(select coalesce(sum(${column}), 0) from ${inventoryLot} where ${lotsOf})`;
    const entryReceivedAt =
      sql`coalesce(${inventoryReceipt.receivedAt}, ${inventoryTransaction.createdAt})`.mapWith(
        inventoryTransaction.createdAt,
      );

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({
          expiresOn: sql<
            string | null
          >`(select max(${inventoryLot.expiresOn})::text from ${inventoryLot} where ${lotsOf})`,
          heldQuantity: lotSum(inventoryLot.heldQuantity),
          id: inventoryTransaction.id,
          ingredientId: ingredient.id,
          ingredientName: ingredient.name,
          lotId: sql<
            string | null
          >`(select ${inventoryLot.id} from ${inventoryLot} where ${lotsOf} order by ${inventoryLot.openedAt} nulls first, ${inventoryLot.createdAt}, ${inventoryLot.id} limit 1)`,
          organizationId: organization.id,
          organizationName: organization.name,
          organizationSlug: organization.slug,
          productionBatchId: inventoryTransaction.productionBatchId,
          quantity: inventoryTransaction.quantity,
          receivedAt: entryReceivedAt,
          remaining: lotSum(inventoryLot.remaining),
          supplierLotNumber: inventoryTransaction.supplierLotNumber,
          supplierName: supplier.name,
          transferredFrom,
          unitCode: ingredient.unitCode,
        })
        .from(inventoryTransaction)
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransaction.ingredientId),
        )
        .innerJoin(
          organization,
          eq(organization.id, inventoryTransaction.organizationId),
        )
        .leftJoin(
          inventoryReceipt,
          eq(inventoryReceipt.id, inventoryTransaction.receiptId),
        )
        .leftJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .where(where)
        .orderBy(desc(entryReceivedAt), desc(inventoryTransaction.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(inventoryTransaction)
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransaction.ingredientId),
        )
        .leftJoin(
          inventoryReceipt,
          eq(inventoryReceipt.id, inventoryTransaction.receiptId),
        )
        .leftJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .where(where),
    ]);

    return {
      data: rows.map(({ supplierName, ...row }) => ({
        ...row,
        ...(canReadPurchasing && { supplierName }),
      })),
      total,
    };
  }

  async traceLot(
    organizationId: string,
    lotId: string,
    { limit = 10, offset = 0, scope = 'allocated' }: LotTraceQueryDto = {},
    canReadPurchasing = true,
  ): Promise<LotTraceResponseDto> {
    const lots = await this.findAffectedLots(
      organizationId,
      lotId,
      canReadPurchasing,
    );
    const [untrackedIngredients, transfers, { data, total }] =
      await Promise.all([
        this.findUntracked(lots),
        loadLotTransfers(
          this.db,
          lots.map(({ id }) => id),
        ),
        this.findOrders(organizationId, lots, scope, { limit, offset }),
      ]);

    return { data, lots, total, transfers, untrackedIngredients };
  }

  async traceLotForExport(
    organizationId: string,
    lotId: string,
    scope: LotTraceScope = 'allocated',
  ): Promise<Pick<LotTraceResponseDto, 'data' | 'lots'>> {
    const lots = await this.findAffectedLots(organizationId, lotId, false);
    const data: TracedOrderDto[] = [];
    for (;;) {
      const page = await this.findOrders(organizationId, lots, scope, {
        limit: TRACE_EXPORT_PAGE,
        offset: data.length,
      });
      data.push(...page.data);
      if (page.data.length < TRACE_EXPORT_PAGE) return { data, lots };
    }
  }

  async traceOrder(
    organizationId: string,
    orderId: string,
    canReadPurchasing: boolean,
  ): Promise<OrderLotTraceResponseDto> {
    const [found] = await this.db
      .select({ id: order.id })
      .from(order)
      .where(and(eq(order.id, orderId), eq(order.sellerId, organizationId)));
    if (!found) throw notFoundError('orderNotFound');

    const [items, consumed, used] = await Promise.all([
      this.db.select().from(orderItem).where(eq(orderItem.orderId, orderId)),
      this.db
        .select({
          id: inventoryTransaction.ingredientId,
          name: ingredient.name,
          quantity: sum(inventoryTransaction.quantity),
        })
        .from(inventoryTransaction)
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransaction.ingredientId),
        )
        .where(eq(inventoryTransaction.orderId, orderId))
        .groupBy(inventoryTransaction.ingredientId, ingredient.name),
      this.allocationsBy(consumption.orderId, [orderId]),
    ]);
    const direct = await this.selectLots(
      inArray(
        inventoryLot.id,
        used.map(({ lotId }) => lotId),
      ),
      canReadPurchasing,
    );
    const batchIds = direct.flatMap(({ productionBatchId }) =>
      productionBatchId ? [productionBatchId] : [],
    );
    const materialUses = await this.allocationsBy(
      consumption.productionBatchId,
      batchIds,
    );
    const materials = await this.selectLots(
      inArray(
        inventoryLot.id,
        materialUses.map(({ lotId }) => lotId),
      ),
      canReadPurchasing,
    );

    const ingredientIdsOf = await loadOrderItemIngredientIds(
      this.db,
      organizationId,
      items,
    );
    const itemIdsUsing = (ingredientId: string) => {
      const matched = items.filter(({ id }) =>
        ingredientIdsOf.get(id)?.has(ingredientId),
      );
      return (matched.length ? matched : items).map(({ id }) => id);
    };

    const lots = direct.flatMap((lot) => {
      const orderItemIds = itemIdsUsing(lot.ingredientId);
      return [
        {
          ...lot,
          derived: lot.productionBatchId !== null,
          orderItemIds,
          usedInLotId: null,
          usedQuantity: used.find(({ lotId }) => lotId === lot.id)!.quantity,
        },
        ...materialUses
          .filter(({ key }) => key === lot.productionBatchId)
          .flatMap(({ lotId }) => materials.filter(({ id }) => id === lotId))
          .map((material) => ({
            ...material,
            derived: false,
            orderItemIds,
            usedInLotId: lot.id,
            usedQuantity: null,
          })),
      ];
    });

    const unlimited = await this.db
      .select({ id: ingredient.id, name: ingredient.name })
      .from(ingredient)
      .where(
        and(
          inArray(ingredient.id, [
            ...new Set(
              [...ingredientIdsOf.values()].flatMap((ids) => [...ids]),
            ),
          ]),
          eq(ingredient.unlimitedStock, true),
        ),
      )
      .orderBy(asc(ingredient.id));
    const oversold = consumed.filter(({ id, quantity }) => {
      const allocated = direct
        .filter(({ ingredientId }) => ingredientId === id)
        .reduce(
          (total, lot) =>
            total +
            Number(used.find(({ lotId }) => lotId === lot.id)!.quantity),
          0,
        );
      return -Number(quantity) - allocated > QUANTITY_TOLERANCE;
    });

    return {
      lots,
      untrackedIngredients: [
        ...unlimited.map((row) => ({
          ...row,
          reason: 'unlimitedStock' as const,
        })),
        ...oversold.map(({ id, name }) => ({
          id,
          name,
          reason: 'oversold' as const,
        })),
      ],
    };
  }

  private async allocationsBy(
    column: typeof consumption.orderId | typeof consumption.productionBatchId,
    keys: string[],
  ) {
    return this.db
      .select({
        key: column,
        lotId: inventoryLotAllocation.lotId,
        quantity: sql<string>`sum(${inventoryLotAllocation.quantity})`,
      })
      .from(inventoryLotAllocation)
      .innerJoin(
        consumption,
        eq(consumption.id, inventoryLotAllocation.transactionId),
      )
      .where(inArray(column, keys))
      .groupBy(column, inventoryLotAllocation.lotId)
      .having(sql`sum(${inventoryLotAllocation.quantity}) > 0`);
  }

  private async selectLots(
    where: SQL | undefined,
    canReadPurchasing: boolean,
  ): Promise<Omit<TracedLotDto, 'derived'>[]> {
    const rows = await this.db
      .select(LOT_COLUMNS)
      .from(inventoryLot)
      .innerJoin(ingredient, eq(ingredient.id, inventoryLot.ingredientId))
      .leftJoin(
        inventoryTransaction,
        eq(inventoryTransaction.id, inventoryLot.transactionId),
      )
      .leftJoin(
        inventoryReceipt,
        eq(inventoryReceipt.id, inventoryLot.receiptId),
      )
      .leftJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
      .where(where)
      .orderBy(asc(inventoryLot.createdAt), asc(inventoryLot.id));

    return rows.map(({ supplierName, ...row }) => ({
      ...row,
      ...(canReadPurchasing && { supplierName }),
    }));
  }

  private async findAffectedLots(
    organizationId: string,
    lotId: string,
    canReadPurchasing: boolean,
  ) {
    const [target] = await this.db
      .select({ ingredientId: inventoryLot.ingredientId })
      .from(inventoryLot)
      .where(
        and(
          eq(inventoryLot.id, lotId),
          eq(inventoryLot.organizationId, organizationId),
        ),
      );
    if (!target) throw notFoundError('lotNotFound');

    const affected = (
      await this.selectLots(
        await sameLotsCondition(this.db, target.ingredientId, lotId),
        canReadPurchasing,
      )
    ).map((lot) => ({ ...lot, derived: false }));
    const seen = new Set(affected.map(({ id }) => id));

    for (let sources = [...seen]; sources.length;) {
      const derived = await this.selectLots(
        and(
          inArray(
            inventoryLot.productionBatchId,
            this.db
              .select({ id: consumption.productionBatchId })
              .from(inventoryLotAllocation)
              .innerJoin(
                consumption,
                eq(consumption.id, inventoryLotAllocation.transactionId),
              )
              .where(
                and(
                  inArray(inventoryLotAllocation.lotId, sources),
                  isNotNull(consumption.productionBatchId),
                ),
              ),
          ),
          eq(inventoryLot.organizationId, organizationId),
        ),
        canReadPurchasing,
      );
      const added = derived.filter(({ id }) => !seen.has(id));
      for (const lot of added) {
        seen.add(lot.id);
        affected.push({ ...lot, derived: true });
      }
      sources = added.map(({ id }) => id);
    }

    return affected;
  }

  private async findUntracked(
    lots: TracedLotDto[],
  ): Promise<UntrackedIngredientDto[]> {
    const ingredientIds = lots.map(({ ingredientId }) => ingredientId);
    const rows = await this.db
      .select({ id: ingredient.id, name: ingredient.name })
      .from(ingredient)
      .where(
        and(
          eq(ingredient.unlimitedStock, true),
          or(
            inArray(ingredient.id, ingredientIds),
            inArray(
              ingredient.recipeId,
              this.db
                .select({ recipeId: recipeIngredient.recipeId })
                .from(recipeIngredient)
                .where(inArray(recipeIngredient.ingredientId, ingredientIds)),
            ),
          ),
        ),
      )
      .orderBy(asc(ingredient.id));

    return rows.map((row) => ({ ...row, reason: 'unlimitedStock' }));
  }

  private async findOrders(
    organizationId: string,
    lots: TracedLotDto[],
    scope: LotTraceScope,
    { limit, offset }: Page,
  ): Promise<{ data: TracedOrderDto[]; total: number }> {
    const matched =
      scope === 'period'
        ? this.ordersInPeriod(lots, await this.findLastUses(lots))
        : this.ordersAllocated(lots);
    const where = and(
      eq(order.sellerId, organizationId),
      inArray(order.id, matched),
    );
    const [orders, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: order.id,
          confirmationNumber: order.confirmationNumber,
          mode: order.mode,
          orderDate: order.orderDate,
          orderNumber: order.orderNumber,
          orderStatus: order.orderStatus,
        })
        .from(order)
        .where(where)
        .orderBy(desc(order.orderDate), desc(order.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(order).where(where),
    ]);
    if (!orders.length) return { data: [], total };

    const orderIds = orders.map(({ id }) => id);
    const lotIngredientOf = new Map(
      lots.map(({ id, ingredientId }) => [id, ingredientId]),
    );
    const [items, uses] = await Promise.all([
      this.db
        .select()
        .from(orderItem)
        .where(inArray(orderItem.orderId, orderIds))
        .orderBy(asc(orderItem.createdAt), asc(orderItem.id)),
      this.allocationsBy(consumption.orderId, orderIds),
    ]);
    const ingredientIdsOf = await loadOrderItemIngredientIds(
      this.db,
      organizationId,
      items,
    );
    const affectedIds = new Set(lotIngredientOf.values());

    return {
      data: orders.map((row) => {
        const allocated = new Map<string, number>();
        for (const { key, lotId, quantity } of uses) {
          const ingredientId = lotIngredientOf.get(lotId);
          if (key === row.id && ingredientId)
            allocated.set(
              ingredientId,
              (allocated.get(ingredientId) ?? 0) + Number(quantity),
            );
        }
        const suspects = allocated.size
          ? new Set(allocated.keys())
          : affectedIds;
        const own = items.filter(({ orderId }) => orderId === row.id);
        const possible = own.filter(({ id }) =>
          [...(ingredientIdsOf.get(id) ?? [])].some((used) =>
            suspects.has(used),
          ),
        );

        return {
          ...row,
          allocations: [...allocated].map(([ingredientId, quantity]) => ({
            ingredientId,
            quantity: quantity.toFixed(3),
          })),
          items: (possible.length ? possible : own).map(
            ({ id, menuItemName, orderQuantity }) => ({
              id,
              name: menuItemName,
              orderQuantity,
            }),
          ),
        };
      }),
      total,
    };
  }

  private ordersAllocated(lots: TracedLotDto[]) {
    return this.db
      .select({ id: consumption.orderId })
      .from(inventoryLotAllocation)
      .innerJoin(
        consumption,
        eq(consumption.id, inventoryLotAllocation.transactionId),
      )
      .where(
        and(
          inArray(
            inventoryLotAllocation.lotId,
            lots.map(({ id }) => id),
          ),
          isNotNull(consumption.orderId),
        ),
      )
      .groupBy(consumption.orderId, inventoryLotAllocation.lotId)
      .having(sql`sum(${inventoryLotAllocation.quantity}) > 0`);
  }

  private async findLastUses(lots: TracedLotDto[]): Promise<Map<string, Date>> {
    const rows = await this.db
      .select({
        lastUsedAt: max(consumption.createdAt),
        lotId: inventoryLotAllocation.lotId,
      })
      .from(inventoryLotAllocation)
      .innerJoin(
        consumption,
        eq(consumption.id, inventoryLotAllocation.transactionId),
      )
      .where(
        inArray(
          inventoryLotAllocation.lotId,
          lots.map(({ id }) => id),
        ),
      )
      .groupBy(inventoryLotAllocation.lotId);

    return new Map(
      rows.flatMap(({ lastUsedAt, lotId }) =>
        lastUsedAt ? [[lotId, lastUsedAt] as const] : [],
      ),
    );
  }

  private ordersInPeriod(lots: TracedLotDto[], lastUses: Map<string, Date>) {
    const now = new Date();
    const inPeriod = lots.map(
      ({ createdAt, heldAt, id, ingredientId, receivedAt, remaining }) => {
        const from = receivedAt < createdAt ? receivedAt : createdAt;
        const until = Number(remaining)
          ? now
          : (heldAt ?? lastUses.get(id) ?? now);

        return and(
          eq(consumption.ingredientId, ingredientId),
          sql`min(${consumption.createdAt}) between ${utcTimestampParam(from)} and ${utcTimestampParam(until)}`,
        );
      },
    );

    return this.db
      .select({ id: consumption.orderId })
      .from(consumption)
      .where(
        and(
          isNotNull(consumption.orderId),
          inArray(consumption.ingredientId, [
            ...new Set(lots.map(({ ingredientId }) => ingredientId)),
          ]),
        ),
      )
      .groupBy(consumption.orderId, consumption.ingredientId)
      .having(and(sql`sum(${consumption.quantity}) < 0`, or(...inPeriod)));
  }
}
