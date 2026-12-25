import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import {
  type Column,
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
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
import { toLanguage } from '../common/utils/language.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import type { Language } from '../db/schema/enums.js';
import {
  type Ingredient,
  ingredient,
  inventoryTransaction,
  purchaseOrder,
  purchaseOrderItem,
  type PurchaseOrderStatus,
  supplier,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import {
  CreatePurchaseOrderDto,
  PURCHASE_ORDER_DATE_FILTER_FIELDS,
  PURCHASE_ORDER_ENUM_FILTER_FIELDS,
  PURCHASE_ORDER_NUMBER_FILTER_FIELDS,
  PURCHASE_ORDER_STRING_FILTER_FIELDS,
  PurchaseOrderListResponseDto,
  PurchaseOrderQueryDto,
  PurchaseOrderResponseDto,
  UpdatePurchaseOrderDto,
} from './dto/purchase-order.dto.js';
import {
  badGatewayError,
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { inOpenStore, lowStockSql } from './low-stock.js';
import { QUANTITY_TOLERANCE } from './menu-stock.service.js';
import { baseQuantityOf } from './pricing.js';
import {
  PurchaseOrderPdfService,
  purchaseOrderPdfName,
} from './purchase-order-pdf.service.js';
import { receivedQuantitiesOf } from './purchase-order-receipts.js';
import {
  PURCHASE_ORDER_TRANSITIONS,
  type PurchaseOrderAction,
} from './purchase-order-transitions.js';

type Tx = Pick<DrizzleDB, 'delete' | 'insert' | 'select' | 'update'>;

type Reader = Pick<DrizzleDB, 'select'>;

type ItemInput = CreatePurchaseOrderDto['items'][number];

type DraftCandidate = Pick<
  Ingredient,
  | 'id'
  | 'organizationId'
  | 'eligibleQuantity'
  | 'eligibleQuantityUnitCode'
  | 'inventoryLevel'
  | 'price'
> & { supplierId: string; leadDays: number | null };

const inOrder = eq(purchaseOrderItem.purchaseOrderId, purchaseOrder.id);

const PURCHASE_ORDER_COLUMNS = {
  id: purchaseOrder.id,
  organizationId: purchaseOrder.organizationId,
  supplierId: purchaseOrder.supplierId,
  supplierName: supplier.name,
  status: purchaseOrder.status,
  source: purchaseOrder.source,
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

const PURCHASE_ORDER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  supplierName: 'last',
  createdByEmail: 'last',
  note: 'last',
  totalPrice: 'last',
  submittedAt: 'last',
};

const DRAFT_USAGE_DAYS = 28;

const DEFAULT_LEAD_DAYS = 1;

const MAX_SUGGESTED_PACKAGES = 999_999;

const OPEN_STATUSES: PurchaseOrderStatus[] = [
  'draft',
  'submitted',
  'partiallyReceived',
];

export const suggestedPackages = ({
  dailyUsage,
  leadDays,
  inventoryLevel,
  packageBaseQuantity,
}: {
  dailyUsage: number;
  leadDays: number | null;
  inventoryLevel: number;
  packageBaseQuantity: number;
}): number =>
  Math.min(
    MAX_SUGGESTED_PACKAGES,
    Math.max(
      1,
      Math.ceil(
        (dailyUsage * ((leadDays ?? DEFAULT_LEAD_DAYS) + 1) -
          Math.max(0, inventoryLevel) -
          QUANTITY_TOLERANCE) /
          packageBaseQuantity,
      ),
    ),
  );

const ownOrder = (organizationId: string, id: string) =>
  and(
    eq(purchaseOrder.id, id),
    eq(purchaseOrder.organizationId, organizationId),
  );

const assertUnmodified = (updatedAt: Date, expectedUpdatedAt?: string) => {
  if (
    expectedUpdatedAt !== undefined &&
    updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()
  )
    throw conflictError('purchaseOrderModified');
};

@Injectable()
export class PurchaseOrdersService {
  private readonly logger = new Logger(PurchaseOrdersService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly configService: ConfigService,
    private readonly mailsService: MailsService,
    private readonly purchaseOrderPdfService: PurchaseOrderPdfService,
  ) {}

  async findAll(
    organizationId: string,
    query: PurchaseOrderQueryDto = {},
  ): Promise<PurchaseOrderListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
      status,
      supplierId,
    } = query;

    const itemCount =
      sql<number>`(select count(*) from ${purchaseOrderItem} where ${inOrder})`.mapWith(
        Number,
      );

    const fieldMap: Record<string, Column | SQL> = {
      supplierName: supplier.name,
      createdByEmail: user.email,
      note: purchaseOrder.note,
      itemCount,
      totalPrice: PURCHASE_ORDER_COLUMNS.totalPrice,
      submittedAt: purchaseOrder.submittedAt,
      createdAt: purchaseOrder.createdAt,
      status: purchaseOrder.status,
    };

    const tiebreakers = [
      orderByDirection(purchaseOrder.createdAt, sortDirection),
      orderByDirection(purchaseOrder.id, sortDirection),
    ];
    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            PURCHASE_ORDER_SORT_NULLS[sortBy],
          ),
          ...tiebreakers,
        ]
      : tiebreakers;

    const where = and(
      eq(purchaseOrder.organizationId, organizationId),
      supplierId ? eq(purchaseOrder.supplierId, supplierId) : undefined,
      status ? eq(purchaseOrder.status, status) : undefined,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            PURCHASE_ORDER_STRING_FILTER_FIELDS,
            PURCHASE_ORDER_DATE_FILTER_FIELDS,
            PURCHASE_ORDER_ENUM_FILTER_FIELDS,
            PURCHASE_ORDER_NUMBER_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: PURCHASE_ORDER_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) =>
          [
            supplier.name,
            purchaseOrder.note,
            user.name,
            user.email,
            localTimeText(purchaseOrder.submittedAt),
            localTimeText(purchaseOrder.createdAt),
          ].map((column) => ilike(column, `%${escapeLike(value)}%`)),
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.selectOrders(where, { itemCount })
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(purchaseOrder)
        .leftJoin(supplier, eq(supplier.id, purchaseOrder.supplierId))
        .leftJoin(user, eq(user.id, purchaseOrder.createdBy))
        .where(where),
    ]);

    return { data, total };
  }

  findOne(
    organizationId: string,
    id: string,
  ): Promise<PurchaseOrderResponseDto> {
    return this.detail(
      this.db,
      organizationId,
      id,
      toLanguage(I18nContext.current()?.lang),
    );
  }

  async pdf(
    organizationId: string,
    id: string,
    lang: Language,
  ): Promise<Buffer> {
    return (await this.document(this.db, organizationId, id, lang)).pdf;
  }

  private async detail(
    db: Reader,
    organizationId: string,
    id: string,
    lang: Language,
  ): Promise<PurchaseOrderResponseDto> {
    const [[order], items, received] = await Promise.all([
      this.selectOrders(ownOrder(organizationId, id), undefined, db),
      db
        .select({
          id: purchaseOrderItem.id,
          ingredientId: purchaseOrderItem.ingredientId,
          ingredientName: ingredient.name,
          unitCode: ingredient.unitCode,
          ingredientSupplierId: ingredient.supplierId,
          ingredientPrice: ingredient.price,
          ingredientPackageQuantity: ingredient.eligibleQuantity,
          ingredientPackageUnitCode: ingredient.eligibleQuantityUnitCode,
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
          asc(localizedTextSql(ingredient.name, lang)),
          asc(purchaseOrderItem.id),
        ),
      receivedQuantitiesOf(db, id).orderBy(
        asc(localizedTextSql(ingredient.name, lang)),
        asc(ingredient.id),
      ),
    ]);
    if (!order) throw notFoundError('purchaseOrderNotFound');

    return {
      ...order,
      items: items.map((item) => ({
        ...item,
        receivedQuantity:
          received.find(
            ({ ingredientId }) => ingredientId === item.ingredientId,
          )?.receivedQuantity ?? '0.000',
      })),
      unorderedItems: received.filter(
        ({ ingredientId }) =>
          !items.some((item) => item.ingredientId === ingredientId),
      ),
    };
  }

  private async document(
    db: Reader,
    organizationId: string,
    id: string,
    lang: Language,
  ) {
    const [order, [store]] = await Promise.all([
      this.detail(db, organizationId, id, lang),
      db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, organizationId)),
    ]);
    const pdf = await this.purchaseOrderPdfService.render(
      store.name,
      order,
      lang,
    );

    return { order, pdf, storeName: store.name };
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
    { expectedUpdatedAt, items, note }: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderResponseDto> {
    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          status: purchaseOrder.status,
          supplierId: purchaseOrder.supplierId,
          updatedAt: purchaseOrder.updatedAt,
        })
        .from(purchaseOrder)
        .where(ownOrder(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('purchaseOrderNotFound');
      if (existing.status !== 'draft')
        throw conflictError('purchaseOrderNotDraft');
      assertUnmodified(existing.updatedAt, expectedUpdatedAt);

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
    expectedUpdatedAt?: string,
  ): Promise<PurchaseOrderResponseDto> {
    const {
      checksSuppliedItems,
      emailsSupplier,
      extraSet,
      fromStatuses,
      toStatus,
    } = PURCHASE_ORDER_TRANSITIONS[action];

    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          status: purchaseOrder.status,
          supplierId: purchaseOrder.supplierId,
          updatedAt: purchaseOrder.updatedAt,
        })
        .from(purchaseOrder)
        .where(ownOrder(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('purchaseOrderNotFound');
      if (!fromStatuses.includes(existing.status))
        throw conflictError('purchaseOrderStatusConflict');
      assertUnmodified(existing.updatedAt, expectedUpdatedAt);
      if (checksSuppliedItems)
        await this.assertSuppliedItems(tx, id, existing.supplierId);

      await tx
        .update(purchaseOrder)
        .set({ ...extraSet?.(), status: toStatus })
        .where(eq(purchaseOrder.id, id));

      if (emailsSupplier) await this.emailSupplier(tx, organizationId, id);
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

  async generateDrafts(now = new Date()): Promise<number> {
    const candidates = await this.db
      .select({
        id: ingredient.id,
        organizationId: ingredient.organizationId,
        supplierId: supplier.id,
        leadDays: supplier.leadDays,
        eligibleQuantity: ingredient.eligibleQuantity,
        eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
        inventoryLevel: ingredient.inventoryLevel,
        price: ingredient.price,
      })
      .from(ingredient)
      .innerJoin(
        supplier,
        and(
          eq(supplier.id, ingredient.supplierId),
          eq(supplier.organizationId, ingredient.organizationId),
        ),
      )
      .where(
        and(
          lowStockSql,
          inOpenStore(this.db),
          isNull(ingredient.recipeId),
          isNotNull(ingredient.eligibleQuantity),
          isNotNull(ingredient.eligibleQuantityUnitCode),
          notExists(
            this.db
              .select({ id: purchaseOrderItem.id })
              .from(purchaseOrderItem)
              .innerJoin(purchaseOrder, inOrder)
              .where(
                and(
                  eq(purchaseOrderItem.ingredientId, ingredient.id),
                  inArray(purchaseOrder.status, OPEN_STATUSES),
                ),
              ),
          ),
        ),
      )
      .orderBy(
        asc(ingredient.organizationId),
        asc(supplier.id),
        asc(ingredient.sortOrder),
        asc(ingredient.id),
      );
    if (!candidates.length) return 0;

    const until = new Date(platformMidnight(now.getTime()));
    const since = new Date(until.getTime() - DRAFT_USAGE_DAYS * DAY_MS);
    const usages = await this.db
      .select({
        ingredientId: inventoryTransaction.ingredientId,
        usage: sql<string>`-sum(${inventoryTransaction.quantity})`,
      })
      .from(inventoryTransaction)
      .where(
        and(
          inArray(
            inventoryTransaction.ingredientId,
            candidates.map(({ id }) => id),
          ),
          or(
            isNotNull(inventoryTransaction.orderId),
            isNotNull(inventoryTransaction.wasteReason),
            and(
              isNotNull(inventoryTransaction.productionBatchId),
              lt(inventoryTransaction.quantity, '0'),
            ),
          ),
          gte(inventoryTransaction.createdAt, utcTimestampParam(since)),
          lt(inventoryTransaction.createdAt, utcTimestampParam(until)),
        ),
      )
      .groupBy(inventoryTransaction.ingredientId);
    const usageById = new Map(
      usages.map(({ ingredientId, usage }) => [ingredientId, Number(usage)]),
    );

    const groups = new Map<string, DraftCandidate[]>();
    for (const candidate of candidates) {
      const key = `${candidate.organizationId}\u0000${candidate.supplierId}`;
      groups.set(key, [...(groups.get(key) ?? []), candidate]);
    }

    let drafted = 0;
    for (const items of groups.values()) {
      try {
        if (await this.draftForSupplier(items, usageById)) drafted += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return drafted;
  }

  private async draftForSupplier(
    items: DraftCandidate[],
    usageById: Map<string, number>,
  ): Promise<boolean> {
    const [{ organizationId, supplierId }] = items;

    return this.db.transaction(async (tx) => {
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
      if (!found) return false;

      const ordered = await tx
        .selectDistinct({ ingredientId: purchaseOrderItem.ingredientId })
        .from(purchaseOrderItem)
        .innerJoin(purchaseOrder, inOrder)
        .where(
          and(
            inArray(
              purchaseOrderItem.ingredientId,
              items.map(({ id }) => id),
            ),
            inArray(purchaseOrder.status, OPEN_STATUSES),
          ),
        );
      const pending = items.filter(
        ({ id }) => !ordered.some(({ ingredientId }) => ingredientId === id),
      );
      if (!pending.length) return false;

      const [existing] = await tx
        .select({ id: purchaseOrder.id })
        .from(purchaseOrder)
        .where(
          and(
            eq(purchaseOrder.organizationId, organizationId),
            eq(purchaseOrder.supplierId, supplierId),
            eq(purchaseOrder.status, 'draft'),
          ),
        )
        .orderBy(desc(purchaseOrder.createdAt), desc(purchaseOrder.id))
        .limit(1)
        .for('update');
      const purchaseOrderId = existing?.id ?? randomUUID();
      if (existing)
        await tx
          .update(purchaseOrder)
          .set({ updatedAt: new Date() })
          .where(eq(purchaseOrder.id, purchaseOrderId));
      else
        await tx.insert(purchaseOrder).values({
          id: purchaseOrderId,
          organizationId,
          source: 'auto',
          supplierId,
        });

      await tx
        .insert(purchaseOrderItem)
        .values(
          pending.map((item) => ({
            id: randomUUID(),
            eligibleQuantity: item.eligibleQuantity!,
            eligibleQuantityUnitCode: item.eligibleQuantityUnitCode!,
            ingredientId: item.id,
            purchaseOrderId,
            quantity: String(
              suggestedPackages({
                dailyUsage: (usageById.get(item.id) ?? 0) / DRAFT_USAGE_DAYS,
                leadDays: item.leadDays,
                inventoryLevel: Number(item.inventoryLevel),
                packageBaseQuantity: baseQuantityOf(item)!,
              }),
            ),
            unitPrice: item.price,
          })),
        )
        .onConflictDoNothing();

      return true;
    });
  }

  private async emailSupplier(
    tx: Reader,
    organizationId: string,
    id: string,
  ): Promise<void> {
    const [recipient] = await tx
      .select({ email: supplier.email })
      .from(purchaseOrder)
      .innerJoin(supplier, eq(supplier.id, purchaseOrder.supplierId))
      .where(eq(purchaseOrder.id, id));
    if (!recipient?.email) return;

    const lang = this.configService.getOrThrow<Language>('FALLBACK_LANGUAGE');
    const { order, pdf, storeName } = await this.document(
      tx,
      organizationId,
      id,
      lang,
    );

    await this.mailsService
      .sendPurchaseOrder({
        email: recipient.email,
        filename: `${purchaseOrderPdfName(id)}.pdf`,
        lang,
        note: order.note,
        organizationName: storeName,
        pdf,
        supplierName: order.supplierName ?? '',
      })
      .catch((error: unknown) => {
        this.logger.error(error);
        throw badGatewayError('purchaseOrderEmailFailed');
      });
  }

  private selectOrders<T extends Record<string, SQL> = Record<never, never>>(
    where: SQL | undefined,
    extra?: T,
    db: Reader = this.db,
  ) {
    return db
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
