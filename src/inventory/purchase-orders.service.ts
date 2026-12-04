import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import {
  ingredient,
  purchaseOrder,
  purchaseOrderItem,
  supplier,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  CreatePurchaseOrderDto,
  PurchaseOrderListResponseDto,
  PurchaseOrderQueryDto,
  PurchaseOrderResponseDto,
  UpdatePurchaseOrderDto,
} from './dto/purchase-order.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { baseQuantityOf } from './pricing.js';
import {
  PURCHASE_ORDER_TRANSITIONS,
  type PurchaseOrderAction,
} from './purchase-order-transitions.js';

type Tx = Pick<DrizzleDB, 'delete' | 'insert' | 'select' | 'update'>;

type ItemInput = CreatePurchaseOrderDto['items'][number];

const inOrder = eq(purchaseOrderItem.purchaseOrderId, purchaseOrder.id);

const PURCHASE_ORDER_COLUMNS = {
  id: purchaseOrder.id,
  organizationId: purchaseOrder.organizationId,
  supplierId: purchaseOrder.supplierId,
  supplierName: supplier.name,
  status: purchaseOrder.status,
  note: purchaseOrder.note,
  submittedAt: purchaseOrder.submittedAt,
  priceCurrency: organization.currency,
  totalPrice: sql<string | null>`(select case
      when count(*) = count(${purchaseOrderItem.unitPrice})
      then round(sum(${purchaseOrderItem.quantity} * ${purchaseOrderItem.unitPrice}), 2) end
    from ${purchaseOrderItem} where ${inOrder})`,
  createdBy: purchaseOrder.createdBy,
  createdByName: user.name,
  createdByEmail: user.email,
  createdAt: purchaseOrder.createdAt,
  updatedAt: purchaseOrder.updatedAt,
};

const ownOrder = (organizationId: string, id: string) =>
  and(
    eq(purchaseOrder.id, id),
    eq(purchaseOrder.organizationId, organizationId),
  );

@Injectable()
export class PurchaseOrdersService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    { limit = 10, offset = 0, status, supplierId }: PurchaseOrderQueryDto = {},
  ): Promise<PurchaseOrderListResponseDto> {
    const where = and(
      eq(purchaseOrder.organizationId, organizationId),
      supplierId ? eq(purchaseOrder.supplierId, supplierId) : undefined,
      status ? eq(purchaseOrder.status, status) : undefined,
    );

    const [data, [{ total }]] = await Promise.all([
      this.selectOrders(where, {
        itemCount:
          sql<number>`(select count(*) from ${purchaseOrderItem} where ${inOrder})`.mapWith(
            Number,
          ),
      })
        .orderBy(desc(purchaseOrder.createdAt), desc(purchaseOrder.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(purchaseOrder).where(where),
    ]);

    return { data, total };
  }

  async findOne(
    organizationId: string,
    id: string,
  ): Promise<PurchaseOrderResponseDto> {
    const [[order], items] = await Promise.all([
      this.selectOrders(ownOrder(organizationId, id)),
      this.db
        .select({
          id: purchaseOrderItem.id,
          ingredientId: purchaseOrderItem.ingredientId,
          ingredientName: ingredient.name,
          unitCode: ingredient.unitCode,
          packageQuantity: purchaseOrderItem.eligibleQuantity,
          packageUnitCode: purchaseOrderItem.eligibleQuantityUnitCode,
          quantity: purchaseOrderItem.quantity,
          unitPrice: purchaseOrderItem.unitPrice,
        })
        .from(purchaseOrderItem)
        .innerJoin(
          ingredient,
          eq(ingredient.id, purchaseOrderItem.ingredientId),
        )
        .where(eq(purchaseOrderItem.purchaseOrderId, id))
        .orderBy(
          asc(
            localizedTextSql(
              ingredient.name,
              toLanguage(I18nContext.current()?.lang),
            ),
          ),
          asc(purchaseOrderItem.id),
        ),
    ]);
    if (!order) throw notFoundError('purchaseOrderNotFound');

    return { ...order, items };
  }

  async create(
    organizationId: string,
    { items, note, supplierId }: CreatePurchaseOrderDto,
    createdBy: string,
  ): Promise<PurchaseOrderResponseDto> {
    const id = randomUUID();

    await this.db.transaction(async (tx) => {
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

      await tx
        .insert(purchaseOrder)
        .values({ id, createdBy, note, organizationId, supplierId });
      await this.replaceItems(tx, organizationId, id, supplierId, items);
    });

    return this.findOne(organizationId, id);
  }

  async update(
    organizationId: string,
    id: string,
    { items, note }: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderResponseDto> {
    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          status: purchaseOrder.status,
          supplierId: purchaseOrder.supplierId,
        })
        .from(purchaseOrder)
        .where(ownOrder(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('purchaseOrderNotFound');
      if (existing.status !== 'draft')
        throw conflictError('purchaseOrderNotDraft');

      if (items)
        await this.replaceItems(
          tx,
          organizationId,
          id,
          existing.supplierId,
          items,
        );

      await tx
        .update(purchaseOrder)
        .set({ note, updatedAt: new Date() })
        .where(eq(purchaseOrder.id, id));
    });

    return this.findOne(organizationId, id);
  }

  async transition(
    organizationId: string,
    id: string,
    action: PurchaseOrderAction,
  ): Promise<PurchaseOrderResponseDto> {
    const { checksSuppliedItems, extraSet, fromStatuses, toStatus } =
      PURCHASE_ORDER_TRANSITIONS[action];

    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          status: purchaseOrder.status,
          supplierId: purchaseOrder.supplierId,
        })
        .from(purchaseOrder)
        .where(ownOrder(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('purchaseOrderNotFound');
      if (!fromStatuses.includes(existing.status))
        throw conflictError('purchaseOrderStatusConflict');
      if (checksSuppliedItems)
        await this.assertSuppliedItems(tx, id, existing.supplierId);

      await tx
        .update(purchaseOrder)
        .set({ ...extraSet?.(), status: toStatus })
        .where(eq(purchaseOrder.id, id));
    });

    return this.findOne(organizationId, id);
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(purchaseOrder)
      .where(
        and(ownOrder(organizationId, id), eq(purchaseOrder.status, 'draft')),
      )
      .returning({ id: purchaseOrder.id });
    if (!deleted.length) {
      await this.assertExists(organizationId, id);
      throw conflictError('purchaseOrderNotDraft');
    }
  }

  private selectOrders<T extends Record<string, SQL> = Record<never, never>>(
    where: SQL | undefined,
    extra?: T,
  ) {
    return this.db
      .select({ ...PURCHASE_ORDER_COLUMNS, ...(extra as T) })
      .from(purchaseOrder)
      .innerJoin(
        organization,
        eq(organization.id, purchaseOrder.organizationId),
      )
      .leftJoin(supplier, eq(supplier.id, purchaseOrder.supplierId))
      .leftJoin(user, eq(user.id, purchaseOrder.createdBy))
      .where(where);
  }

  private async assertExists(organizationId: string, id: string) {
    const [found] = await this.db
      .select({ id: purchaseOrder.id })
      .from(purchaseOrder)
      .where(ownOrder(organizationId, id));
    if (!found) throw notFoundError('purchaseOrderNotFound');
  }

  private async assertSuppliedItems(
    tx: Tx,
    purchaseOrderId: string,
    supplierId: string | null,
  ): Promise<void> {
    if (!supplierId) throw conflictError('purchaseOrderSupplierMissing');

    const items = await tx
      .select({ supplierId: ingredient.supplierId })
      .from(purchaseOrderItem)
      .innerJoin(ingredient, eq(ingredient.id, purchaseOrderItem.ingredientId))
      .where(eq(purchaseOrderItem.purchaseOrderId, purchaseOrderId));
    if (!items.length) throw conflictError('purchaseOrderItemsMissing');
    if (items.some((item) => item.supplierId !== supplierId))
      throw badRequestError('purchaseOrderIngredientNotSupplied');
  }

  private async replaceItems(
    tx: Tx,
    organizationId: string,
    purchaseOrderId: string,
    supplierId: string | null,
    items: ItemInput[],
  ): Promise<void> {
    const ingredientIds = items.map(({ ingredientId }) => ingredientId);
    const specs = await tx
      .select({
        id: ingredient.id,
        eligibleQuantity: ingredient.eligibleQuantity,
        eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
        price: ingredient.price,
        recipeId: ingredient.recipeId,
        supplierId: ingredient.supplierId,
        unlimitedStock: ingredient.unlimitedStock,
      })
      .from(ingredient)
      .where(
        and(
          inArray(ingredient.id, ingredientIds),
          eq(ingredient.organizationId, organizationId),
        ),
      )
      .orderBy(asc(ingredient.id))
      .for('key share');

    const values = items.map(({ ingredientId, quantity }) => {
      const spec = specs.find(({ id }) => id === ingredientId);
      if (!spec) throw notFoundError('ingredientNotFound');
      if (spec.recipeId)
        throw badRequestError('purchaseOrderSourcedIngredient');
      if (spec.unlimitedStock)
        throw badRequestError('purchaseOrderUnlimitedStock');
      if (!supplierId || spec.supplierId !== supplierId)
        throw badRequestError('purchaseOrderIngredientNotSupplied');
      if (!baseQuantityOf(spec))
        throw badRequestError('purchaseOrderPackageMissing');

      return {
        id: randomUUID(),
        eligibleQuantity: spec.eligibleQuantity!,
        eligibleQuantityUnitCode: spec.eligibleQuantityUnitCode!,
        ingredientId,
        purchaseOrderId,
        quantity,
        unitPrice: spec.price,
      };
    });

    await tx
      .delete(purchaseOrderItem)
      .where(
        and(
          eq(purchaseOrderItem.purchaseOrderId, purchaseOrderId),
          notInArray(purchaseOrderItem.ingredientId, ingredientIds),
        ),
      );
    await tx
      .insert(purchaseOrderItem)
      .values(values)
      .onConflictDoUpdate({
        target: [
          purchaseOrderItem.purchaseOrderId,
          purchaseOrderItem.ingredientId,
        ],
        set: {
          eligibleQuantity: sql`excluded.eligible_quantity`,
          eligibleQuantityUnitCode: sql`excluded.eligible_quantity_unit_code`,
          quantity: sql`excluded.quantity`,
          unitPrice: sql`excluded.unit_price`,
          updatedAt: new Date(),
        },
      });
  }
}
