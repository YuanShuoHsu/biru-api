import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { createHash, randomUUID } from 'node:crypto';

import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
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
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import {
  ingredient,
  inventoryLot,
  inventoryLotAllocation,
  inventoryTransaction,
  inventoryTransfer,
  inventoryTransferItem,
  type InventoryTransfer,
  type InventoryTransferItem,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  INVENTORY_TRANSFER_EVENT,
  type InventoryTransferEvent,
} from '../events/inventory-transfer.event.js';

import type { IngredientShortfallDto } from './dto/inventory-transaction-response.dto.js';
import {
  INVENTORY_TRANSFER_DATE_FILTER_FIELDS,
  INVENTORY_TRANSFER_ENUM_FILTER_FIELDS,
  INVENTORY_TRANSFER_NUMBER_FILTER_FIELDS,
  INVENTORY_TRANSFER_STRING_FILTER_FIELDS,
  type CreatedInventoryTransferResponseDto,
  type CreateInventoryTransferDto,
  type InventoryTransferDirection,
  type InventoryTransferListResponseDto,
  type InventoryTransferPaginationQueryDto,
  type InventoryTransferResponseDto,
  type InventoryTransferStoreDto,
  type ReceiveInventoryTransferDto,
  type SuggestedIngredientDto,
} from './dto/inventory-transfer.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import {
  fromMilli,
  InventoryTransactionsService,
  LOT_CONSUMPTION_ORDER,
  shortfallOf,
  toMilli,
  type ReturnableLot,
  type Tx,
} from './inventory-transactions.service.js';
import { QUANTITY_TOLERANCE } from './menu-stock.service.js';
import { baseQuantityOf, unitPriceSql } from './pricing.js';

const receiver = alias(user, 'receiver');
const canceller = alias(user, 'canceller');

const TRANSFER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  note: 'last',
  receivedAt: 'last',
  totalCost: 'last',
};

type SentPart = {
  expiresOn: string | null;
  held: boolean;
  holdReason: string | null;
  lotId: string | null;
  openedAt: Date | null;
  openedBy: string | null;
  quantity: number;
  supplierLotNumber: string | null;
  unitCost: string | null;
};

const costOf = (
  parts: Pick<SentPart, 'quantity' | 'unitCost'>[],
): string | null =>
  parts.some(({ unitCost }) => unitCost === null)
    ? null
    : parts
        .reduce(
          (sum, { quantity, unitCost }) =>
            sum + (quantity / 1000) * Number(unitCost),
          0,
        )
        .toFixed(2);

const takeParts = (parts: SentPart[], quantity: number) => {
  let left = quantity;
  const taken: SentPart[] = [];
  const rest: SentPart[] = [];
  for (const part of parts) {
    const used = Math.min(left, part.quantity);
    left -= used;
    if (used) taken.push({ ...part, quantity: used });
    if (part.quantity > used)
      rest.push({ ...part, quantity: part.quantity - used });
  }

  return { rest, taken };
};

@Injectable()
export class InventoryTransfersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
  ) {}

  findStores(organizationId: string): Promise<InventoryTransferStoreDto[]> {
    return this.db
      .select({ id: organization.id, name: organization.name })
      .from(organization)
      .where(and(ne(organization.id, organizationId), this.isOpenStore()))
      .orderBy(asc(organization.name), asc(organization.id));
  }

  async findAll(
    organizationId: string,
    query: InventoryTransferPaginationQueryDto,
    canReadPurchasing: boolean,
  ): Promise<InventoryTransferListResponseDto> {
    const {
      filterField,
      filterOperator,
      filterValue,
      limit = 10,
      offset = 0,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;
    if (!canReadPurchasing && [sortBy, filterField].includes('totalCost'))
      throw accessForbiddenError();

    const itemsOf = sql`from ${inventoryTransferItem} where ${eq(inventoryTransferItem.transferId, inventoryTransfer.id)}`;
    const itemCount = sql<number>`(select count(*) ${itemsOf})`.mapWith(Number);
    const totalCost = sql<
      string | null
    >`(select case when count(*) = count(${inventoryTransferItem.cost}) then sum(${inventoryTransferItem.cost}) end ${itemsOf})`;
    const direction = sql<InventoryTransferDirection>`case when ${eq(inventoryTransfer.toOrganizationId, organizationId)} then 'in' else 'out' end`;
    const fieldMap: Record<string, Column | SQL> = {
      direction,
      itemCount,
      note: inventoryTransfer.note,
      receivedAt: inventoryTransfer.receivedAt,
      sentAt: inventoryTransfer.sentAt,
      status: sql`${inventoryTransfer.status}::text`,
      storeName: organization.name,
      totalCost,
    };
    const tiebreakers = [
      orderByDirection(inventoryTransfer.sentAt, sortDirection),
      orderByDirection(inventoryTransfer.id, sortDirection),
    ];
    const own = this.ofStore(organizationId);
    const where = and(
      own,
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            INVENTORY_TRANSFER_STRING_FILTER_FIELDS,
            INVENTORY_TRANSFER_DATE_FILTER_FIELDS,
            INVENTORY_TRANSFER_ENUM_FILTER_FIELDS,
            INVENTORY_TRANSFER_NUMBER_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: INVENTORY_TRANSFER_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(organization.name, `%${escapeLike(value)}%`),
          ilike(inventoryTransfer.note, `%${escapeLike(value)}%`),
          ilike(
            localTimeText(inventoryTransfer.sentAt),
            `%${escapeLike(value)}%`,
          ),
        ],
      }),
    );
    const otherStore = this.isOtherStore(organizationId);

    const [rows, [{ total }], [{ awaitingReceipt }]] = await Promise.all([
      this.db
        .select({
          cancelledAt: inventoryTransfer.cancelledAt,
          direction,
          id: inventoryTransfer.id,
          itemCount,
          note: inventoryTransfer.note,
          receivedAt: inventoryTransfer.receivedAt,
          receivedNote: inventoryTransfer.receivedNote,
          sentAt: inventoryTransfer.sentAt,
          status: inventoryTransfer.status,
          storeName: organization.name,
          totalCost,
        })
        .from(inventoryTransfer)
        .innerJoin(organization, otherStore)
        .where(where)
        .orderBy(
          ...(sortBy
            ? [
                orderByDirection(
                  fieldMap[sortBy],
                  sortDirection,
                  TRANSFER_SORT_NULLS[sortBy],
                ),
              ]
            : []),
          ...tiebreakers,
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(inventoryTransfer)
        .innerJoin(organization, otherStore)
        .where(where),
      this.db
        .select({ awaitingReceipt: count() })
        .from(inventoryTransfer)
        .where(
          and(
            eq(inventoryTransfer.toOrganizationId, organizationId),
            eq(inventoryTransfer.status, 'inTransit'),
          ),
        ),
    ]);

    return {
      awaitingReceipt,
      data: rows.map(({ totalCost, ...row }) => ({
        ...row,
        ...(canReadPurchasing && { totalCost }),
      })),
      total,
    };
  }

  async findOne(
    organizationId: string,
    transferId: string,
    canReadPurchasing: boolean,
  ): Promise<InventoryTransferResponseDto> {
    const [found] = await this.db
      .select({
        cancelledByEmail: canceller.email,
        cancelledByName: canceller.name,
        receivedByEmail: receiver.email,
        receivedByName: receiver.name,
        sentByEmail: user.email,
        sentByName: user.name,
        storeName: organization.name,
        transfer: inventoryTransfer,
      })
      .from(inventoryTransfer)
      .innerJoin(organization, this.isOtherStore(organizationId))
      .leftJoin(user, eq(user.id, inventoryTransfer.sentBy))
      .leftJoin(receiver, eq(receiver.id, inventoryTransfer.receivedBy))
      .leftJoin(canceller, eq(canceller.id, inventoryTransfer.cancelledBy))
      .where(
        and(eq(inventoryTransfer.id, transferId), this.ofStore(organizationId)),
      );
    if (!found) throw notFoundError('transferNotFound');

    const {
      cancelledByEmail,
      cancelledByName,
      receivedByEmail,
      receivedByName,
      sentByEmail,
      sentByName,
      storeName,
      transfer,
    } = found;
    const isReceiver = transfer.toOrganizationId === organizationId;
    const items = await this.loadItems(this.db, transferId);
    const [partsOf, suggestions] = await Promise.all([
      this.loadSentParts(this.db, transfer, items),
      isReceiver && transfer.status === 'inTransit'
        ? this.suggestIngredients(organizationId, items)
        : new Map<string, SuggestedIngredientDto>(),
    ]);
    const costs = items.map(({ cost }) => cost);

    return {
      cancelledAt: transfer.cancelledAt,
      cancelledByName,
      direction: isReceiver ? 'in' : 'out',
      id: transfer.id,
      items: items.map((item) => ({
        id: item.id,
        ingredientId: isReceiver
          ? item.receivedIngredientId
          : item.ingredientId,
        ingredientName: item.ingredientName,
        lots: partsOf
          .get(item.id)!
          .filter(({ lotId }) => lotId !== null)
          .map(
            ({ expiresOn, held, openedAt, quantity, supplierLotNumber }) => ({
              expiresOn,
              held,
              openedAt,
              quantity: fromMilli(quantity),
              supplierLotNumber,
            }),
          ),
        quantity: item.quantity,
        receivedQuantity: item.receivedQuantity,
        shortageReason: item.shortageReason,
        suggestedIngredient: suggestions.get(item.id) ?? null,
        unitCode: item.unitCode,
        ...(canReadPurchasing && { cost: item.cost }),
      })),
      note: transfer.note,
      receivedAt: transfer.receivedAt,
      receivedByName,
      receivedNote: transfer.receivedNote,
      sentAt: transfer.sentAt,
      sentByName,
      status: transfer.status,
      storeName,
      ...(isReceiver ? { receivedByEmail } : { cancelledByEmail, sentByEmail }),
      ...(canReadPurchasing && {
        totalCost: costs.some((cost) => cost === null)
          ? null
          : costs.reduce((sum, cost) => sum + Number(cost), 0).toFixed(2),
      }),
    };
  }

  async send(
    organizationId: string,
    dto: CreateInventoryTransferDto,
    idempotencyKey: string | null,
    canReadPurchasing: boolean,
    sentBy: string,
  ): Promise<CreatedInventoryTransferResponseDto> {
    const { items, note, toOrganizationId } = dto;
    if (
      items.some(
        ({ packages, quantity }) => (packages == null) === (quantity == null),
      )
    )
      throw badRequestError('receiptQuantityRequired');
    if (toOrganizationId === organizationId)
      throw badRequestError('transferSameStore');

    const idempotencyFingerprint = idempotencyKey
      ? createHash('sha256').update(JSON.stringify(dto)).digest('hex')
      : null;

    const { lowStock, shortfalls, transferId } = await this.db.transaction(
      async (tx) => {
        const [store] = await tx
          .select({ id: organization.id })
          .from(organization)
          .where(and(eq(organization.id, toOrganizationId), this.isOpenStore()))
          .for('key share');
        if (!store) throw badRequestError('transferStoreUnavailable');

        const [transfer] = await tx
          .insert(inventoryTransfer)
          .values({
            id: randomUUID(),
            fromOrganizationId: organizationId,
            idempotencyFingerprint,
            idempotencyKey,
            note,
            sentAt: new Date(),
            sentBy,
            toOrganizationId,
          })
          .onConflictDoNothing({
            target: [
              inventoryTransfer.fromOrganizationId,
              inventoryTransfer.idempotencyKey,
            ],
          })
          .returning({ id: inventoryTransfer.id });
        if (!transfer) {
          const [existing] = await tx
            .select({
              id: inventoryTransfer.id,
              idempotencyFingerprint: inventoryTransfer.idempotencyFingerprint,
            })
            .from(inventoryTransfer)
            .where(
              and(
                eq(inventoryTransfer.fromOrganizationId, organizationId),
                eq(inventoryTransfer.idempotencyKey, idempotencyKey!),
              ),
            );
          if (existing.idempotencyFingerprint !== idempotencyFingerprint)
            throw conflictError('transferIdempotencyConflict');

          return { lowStock: null, shortfalls: [], transferId: existing.id };
        }

        const locked = await tx
          .select({
            eligibleQuantity: ingredient.eligibleQuantity,
            eligibleQuantityUnitCode: ingredient.eligibleQuantityUnitCode,
            id: ingredient.id,
            inventoryLevel: ingredient.inventoryLevel,
            name: ingredient.name,
            unitCode: ingredient.unitCode,
            unitPrice: unitPriceSql,
            unlimitedStock: ingredient.unlimitedStock,
          })
          .from(ingredient)
          .where(
            and(
              eq(ingredient.organizationId, organizationId),
              inArray(
                ingredient.id,
                items.map(({ ingredientId }) => ingredientId),
              ),
            ),
          )
          .orderBy(asc(ingredient.id))
          .for('update');

        const lines = items.map(
          ({ ingredientId, lotId, packages, quantity }, sortOrder) => {
            const source = locked.find(({ id }) => id === ingredientId);
            if (!source) throw notFoundError('ingredientNotFound');
            if (source.unlimitedStock)
              throw badRequestError('unlimitedStockTransfer');
            const packageBaseQuantity = baseQuantityOf(source);
            if (packages != null && !packageBaseQuantity)
              throw badRequestError('receiptPackageMissing');

            return {
              id: randomUUID(),
              lotId,
              quantity: Number(
                (packages != null
                  ? Number(packages) * packageBaseQuantity!
                  : Number(quantity)
                ).toFixed(3),
              ),
              sortOrder,
              source,
            };
          },
        );
        await tx.insert(inventoryTransferItem).values(
          lines.map(({ id, quantity, sortOrder, source }) => ({
            id,
            ingredientId: source.id,
            ingredientName: source.name,
            quantity: String(quantity),
            sortOrder,
            transferId: transfer.id,
            unitCode: source.unitCode,
          })),
        );

        const lowStock = [];
        // 指定批次的先扣，避免同一食材沒指定批次的先把那一批扣掉
        for (const { id, lotId, quantity, source } of [...lines].sort(
          (a, b) => Number(!a.lotId) - Number(!b.lotId),
        )) {
          if (lotId) await this.assertLotCovers(tx, source.id, lotId, quantity);
          const sent = await this.inventoryTransactionsService.record(
            [
              {
                ingredientId: source.id,
                quantity: -quantity,
                unitCost: source.unitPrice?.toString() ?? null,
              },
            ],
            {
              createdBy: sentBy,
              drawnLotId: lotId,
              note,
              organizationId,
              transferItemId: id,
            },
            tx,
          );
          lowStock.push(...sent.lowStock);
        }
        const sentItems = await this.loadItems(tx, transfer.id);
        for (const [itemId, parts] of await this.loadSentParts(
          tx,
          { fromOrganizationId: organizationId },
          sentItems,
        ))
          await tx
            .update(inventoryTransferItem)
            .set({ cost: costOf(parts) })
            .where(eq(inventoryTransferItem.id, itemId));

        return {
          lowStock,
          shortfalls: locked.flatMap(
            ({
              id,
              inventoryLevel,
              name,
              unitCode,
            }): IngredientShortfallDto[] => {
              const shortfall = shortfallOf(
                lines
                  .filter(({ source }) => source.id === id)
                  .reduce((sum, { quantity }) => sum + quantity, 0),
                inventoryLevel,
              );

              return shortfall > QUANTITY_TOLERANCE
                ? [{ id, name, shortfall: shortfall.toFixed(3), unitCode }]
                : [];
            },
          ),
          transferId: transfer.id,
        };
      },
    );

    if (lowStock) {
      this.inventoryTransactionsService.notifyLowStock(
        organizationId,
        lowStock,
      );
      this.notify({
        kind: 'sent',
        organizationId: toOrganizationId,
        transferId,
      });
    }

    return {
      ...(await this.findOne(organizationId, transferId, canReadPurchasing)),
      shortfalls,
    };
  }

  async receive(
    organizationId: string,
    transferId: string,
    { items: received, note }: ReceiveInventoryTransferDto,
    canReadPurchasing: boolean,
    receivedBy: string,
  ): Promise<InventoryTransferResponseDto> {
    const { fromOrganizationId, short } = await this.db.transaction(
      async (tx) => {
        const transfer = await this.lockInTransit(
          tx,
          transferId,
          eq(inventoryTransfer.toOrganizationId, organizationId),
        );
        const items = await this.loadItems(tx, transferId);
        const lines = items.map((item) => {
          const line = received.find(({ id }) => id === item.id);
          if (!line) throw badRequestError('transferItemsIncomplete');
          const quantity = toMilli(line.receivedQuantity);
          const shortage = toMilli(item.quantity) - quantity;
          if (shortage < 0) throw badRequestError('transferQuantityExceeded');
          if (shortage && !line.shortageReason)
            throw badRequestError('transferShortageReasonRequired');
          if (quantity && !line.ingredientId)
            throw badRequestError('transferIngredientRequired');

          return {
            ingredientId: quantity ? line.ingredientId! : null,
            item,
            quantity,
            shortage,
            shortageReason: shortage ? line.shortageReason! : null,
          };
        });
        if (received.length !== items.length)
          throw badRequestError('transferItemsIncomplete');

        const locked = await this.lockIngredients(
          tx,
          lines.flatMap(({ ingredientId, item, shortage }) => [
            ingredientId,
            shortage ? item.ingredientId : null,
          ]),
        );
        for (const { ingredientId, item } of lines) {
          if (!ingredientId) continue;
          const target = locked.find(({ id }) => id === ingredientId);
          if (target?.organizationId !== organizationId)
            throw notFoundError('ingredientNotFound');
          if (target.unitCode !== item.unitCode)
            throw badRequestError('transferUnitMismatch');
        }

        const partsOf = await this.loadSentParts(tx, transfer, items);
        for (const line of lines) {
          const { ingredientId, item, quantity, shortage, shortageReason } =
            line;
          const { rest, taken } = takeParts(partsOf.get(item.id)!, quantity);
          if (ingredientId)
            await this.stockIn(tx, taken, {
              ingredientId,
              note,
              organizationId,
              receivedBy,
              transferItemId: item.id,
            });
          if (shortage)
            await this.returnParts(tx, item, rest, {
              createdBy: receivedBy,
              damaged: shortageReason === 'damaged',
              note,
              organizationId: transfer.fromOrganizationId,
            });
          await tx
            .update(inventoryTransferItem)
            .set({
              cost: costOf(taken),
              receivedIngredientId: ingredientId,
              receivedQuantity: fromMilli(quantity),
              shortageReason,
            })
            .where(eq(inventoryTransferItem.id, item.id));
        }
        await tx
          .update(inventoryTransfer)
          .set({
            receivedAt: new Date(),
            receivedBy,
            receivedNote: note,
            status: 'received',
          })
          .where(eq(inventoryTransfer.id, transferId));

        return {
          fromOrganizationId: transfer.fromOrganizationId,
          short: lines.some(({ shortage }) => shortage > 0),
        };
      },
    );
    if (short)
      this.notify({
        kind: 'short',
        organizationId: fromOrganizationId,
        transferId,
      });

    return this.findOne(organizationId, transferId, canReadPurchasing);
  }

  async cancel(
    organizationId: string,
    transferId: string,
    canReadPurchasing: boolean,
    cancelledBy: string,
  ): Promise<InventoryTransferResponseDto> {
    const toOrganizationId = await this.db.transaction(async (tx) => {
      const transfer = await this.lockInTransit(
        tx,
        transferId,
        eq(inventoryTransfer.fromOrganizationId, organizationId),
      );
      const items = await this.loadItems(tx, transferId);
      await this.lockIngredients(
        tx,
        items.map(({ ingredientId }) => ingredientId),
      );
      const partsOf = await this.loadSentParts(tx, transfer, items);
      for (const item of items)
        await this.returnParts(tx, item, partsOf.get(item.id)!, {
          createdBy: cancelledBy,
          damaged: false,
          note: null,
          organizationId,
        });
      await tx
        .update(inventoryTransfer)
        .set({ cancelledAt: new Date(), cancelledBy, status: 'cancelled' })
        .where(eq(inventoryTransfer.id, transferId));

      return transfer.toOrganizationId;
    });
    this.notify({
      kind: 'cancelled',
      organizationId: toOrganizationId,
      transferId,
    });

    return this.findOne(organizationId, transferId, canReadPurchasing);
  }

  private isOpenStore(): SQL | undefined {
    return isNull(organization.closedAt);
  }

  private ofStore(organizationId: string): SQL | undefined {
    return or(
      eq(inventoryTransfer.fromOrganizationId, organizationId),
      eq(inventoryTransfer.toOrganizationId, organizationId),
    );
  }

  private isOtherStore(organizationId: string): SQL | undefined {
    return and(
      ne(organization.id, organizationId),
      or(
        eq(organization.id, inventoryTransfer.fromOrganizationId),
        eq(organization.id, inventoryTransfer.toOrganizationId),
      ),
    );
  }

  private notify(event: InventoryTransferEvent): void {
    this.eventEmitter.emit(INVENTORY_TRANSFER_EVENT, event);
  }

  private async assertLotCovers(
    tx: Tx,
    ingredientId: string,
    lotId: string,
    quantity: number,
  ): Promise<void> {
    const [lot] = await tx
      .select({ remaining: inventoryLot.remaining })
      .from(inventoryLot)
      .where(
        and(
          eq(inventoryLot.id, lotId),
          eq(inventoryLot.ingredientId, ingredientId),
        ),
      );
    if (!lot) throw notFoundError('lotNotFound');
    if (toMilli(lot.remaining) < toMilli(quantity))
      throw conflictError('transferLotInsufficient');
  }

  private async lockInTransit(
    tx: Tx,
    transferId: string,
    ofOrganization: SQL,
  ): Promise<InventoryTransfer> {
    const [transfer] = await tx
      .select()
      .from(inventoryTransfer)
      .where(and(eq(inventoryTransfer.id, transferId), ofOrganization))
      .for('update');
    if (!transfer) throw notFoundError('transferNotFound');
    if (transfer.status !== 'inTransit')
      throw conflictError('transferNotInTransit');

    return transfer;
  }

  private lockIngredients(tx: Tx, ids: (string | null)[]) {
    return tx
      .select({
        id: ingredient.id,
        organizationId: ingredient.organizationId,
        unitCode: ingredient.unitCode,
      })
      .from(ingredient)
      .where(
        inArray(
          ingredient.id,
          ids.filter((id) => id !== null),
        ),
      )
      .orderBy(asc(ingredient.id))
      .for('update');
  }

  private loadItems(
    db: Pick<DrizzleDB, 'select'>,
    transferId: string,
  ): Promise<InventoryTransferItem[]> {
    return db
      .select()
      .from(inventoryTransferItem)
      .where(eq(inventoryTransferItem.transferId, transferId))
      .orderBy(
        asc(inventoryTransferItem.sortOrder),
        asc(inventoryTransferItem.id),
      );
  }

  private async loadSentParts(
    db: Pick<DrizzleDB, 'select'>,
    { fromOrganizationId }: Pick<InventoryTransfer, 'fromOrganizationId'>,
    items: Pick<InventoryTransferItem, 'id' | 'quantity'>[],
  ): Promise<Map<string, SentPart[]>> {
    const sent = and(
      inArray(
        inventoryTransaction.transferItemId,
        items.map(({ id }) => id),
      ),
      eq(inventoryTransaction.organizationId, fromOrganizationId),
      isNull(inventoryTransaction.wasteReason),
      lt(inventoryTransaction.quantity, '0'),
    );
    const origin = alias(inventoryTransaction, 'origin');
    const transactions = await db
      .select({
        itemId: inventoryTransaction.transferItemId,
        unitCost: inventoryTransaction.unitCost,
      })
      .from(inventoryTransaction)
      .where(sent);
    const allocations = await db
      .select({
        expiresOn: inventoryLot.expiresOn,
        heldAt: inventoryLot.heldAt,
        holdReason: inventoryLot.holdReason,
        itemId: inventoryTransaction.transferItemId,
        lotId: inventoryLot.id,
        openedAt: inventoryLot.openedAt,
        openedBy: inventoryLot.openedBy,
        quantity: inventoryLotAllocation.quantity,
        supplierLotNumber: origin.supplierLotNumber,
        unitCost: inventoryLot.unitCost,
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
      .leftJoin(origin, eq(origin.id, inventoryLot.transactionId))
      .where(sent)
      .orderBy(...LOT_CONSUMPTION_ORDER);

    return new Map(
      items.map(({ id, quantity }) => {
        const fallbackCost =
          transactions.find(({ itemId }) => itemId === id)?.unitCost ?? null;
        const parts: SentPart[] = allocations
          .filter(({ itemId }) => itemId === id)
          .map(({ heldAt, itemId: _itemId, quantity, unitCost, ...lot }) => ({
            ...lot,
            held: heldAt !== null,
            quantity: toMilli(quantity),
            unitCost: unitCost ?? fallbackCost,
          }));
        const untracked =
          toMilli(quantity) -
          parts.reduce((sum, part) => sum + part.quantity, 0);

        return [
          id,
          untracked > 0
            ? [
                ...parts,
                {
                  expiresOn: null,
                  held: false,
                  holdReason: null,
                  lotId: null,
                  openedAt: null,
                  openedBy: null,
                  quantity: untracked,
                  supplierLotNumber: null,
                  unitCost: fallbackCost,
                },
              ]
            : parts,
        ];
      }),
    );
  }

  private async stockIn(
    tx: Tx,
    parts: SentPart[],
    {
      ingredientId,
      note,
      organizationId,
      receivedBy,
      transferItemId,
    }: {
      ingredientId: string;
      note?: string | null;
      organizationId: string;
      receivedBy: string;
      transferItemId: string;
    },
  ): Promise<void> {
    const { created } = await this.inventoryTransactionsService.record(
      parts.map(
        ({
          expiresOn,
          openedAt,
          openedBy,
          quantity,
          supplierLotNumber,
          unitCost,
        }) => ({
          expiresOn,
          ingredientId,
          openedAt,
          openedBy,
          quantity: quantity / 1000,
          supplierLotNumber,
          unitCost,
        }),
      ),
      { createdBy: receivedBy, note, organizationId, transferItemId },
      tx,
    );

    for (const [index, { held, holdReason }] of parts.entries()) {
      if (!held) continue;
      const lots = await tx
        .select()
        .from(inventoryLot)
        .where(eq(inventoryLot.transactionId, created[index].id));
      await this.inventoryTransactionsService.holdLots(tx, lots, {
        heldBy: null,
        reason: holdReason,
      });
    }
  }

  private async returnParts(
    tx: Tx,
    { id, ingredientId }: InventoryTransferItem,
    parts: SentPart[],
    {
      createdBy,
      damaged,
      note,
      organizationId,
    }: {
      createdBy: string;
      damaged: boolean;
      note?: string | null;
      organizationId: string;
    },
  ): Promise<void> {
    if (!ingredientId) return;
    const returnable = parts.flatMap(({ lotId, quantity }): ReturnableLot[] =>
      lotId ? [{ lotId, quantity }] : [],
    );
    const options = { createdBy, note, organizationId, transferItemId: id };
    await this.inventoryTransactionsService.record(
      [
        {
          ingredientId,
          quantity:
            parts.reduce((sum, { quantity }) => sum + quantity, 0) / 1000,
          unitCost: parts[0].unitCost,
        },
      ],
      { ...options, returnableLots: new Map([[ingredientId, returnable]]) },
      tx,
    );
    if (damaged) {
      const wasteBatchId = randomUUID();
      for (const { lotId, quantity, unitCost } of parts)
        await this.inventoryTransactionsService.record(
          [{ ingredientId, quantity: -quantity / 1000, unitCost }],
          {
            ...options,
            drawnLotId: lotId ?? undefined,
            wasteBatchId,
            wasteReason: 'damaged',
          },
          tx,
        );
    }
    await this.inventoryTransactionsService.holdReturnedLots(
      returnable.map(({ lotId }) => lotId),
      tx,
    );
  }

  private async suggestIngredients(
    organizationId: string,
    items: InventoryTransferItem[],
  ): Promise<Map<string, SuggestedIngredientDto>> {
    const sourceIds = items.flatMap(({ ingredientId }) =>
      ingredientId ? [ingredientId] : [],
    );
    const nameOf = sql<
      string | null
    >`${ingredient.name} ->> ${DEFAULT_LANGUAGE}`;
    const names = items.flatMap(({ ingredientName }) => {
      const name = ingredientName[DEFAULT_LANGUAGE];
      return name ? [name] : [];
    });
    const [previous, sameName] = await Promise.all([
      this.db
        .select({
          id: ingredient.id,
          name: ingredient.name,
          sourceId: inventoryTransferItem.ingredientId,
          unitCode: ingredient.unitCode,
        })
        .from(inventoryTransferItem)
        .innerJoin(
          ingredient,
          eq(ingredient.id, inventoryTransferItem.receivedIngredientId),
        )
        .where(
          and(
            eq(ingredient.organizationId, organizationId),
            inArray(inventoryTransferItem.ingredientId, sourceIds),
            isNotNull(inventoryTransferItem.receivedIngredientId),
          ),
        )
        .orderBy(desc(inventoryTransferItem.createdAt)),
      this.db
        .select({
          id: ingredient.id,
          name: ingredient.name,
          unitCode: ingredient.unitCode,
        })
        .from(ingredient)
        .where(
          and(
            eq(ingredient.organizationId, organizationId),
            inArray(nameOf, names),
          ),
        )
        .orderBy(asc(ingredient.sortOrder), asc(ingredient.id)),
    ]);

    return new Map(
      items.flatMap(
        ({
          id,
          ingredientId,
          ingredientName,
          unitCode,
        }): [string, SuggestedIngredientDto][] => {
          const match =
            previous.find(
              (row) =>
                row.sourceId === ingredientId && row.unitCode === unitCode,
            ) ??
            sameName.find(
              (row) =>
                row.name[DEFAULT_LANGUAGE] ===
                  ingredientName[DEFAULT_LANGUAGE] && row.unitCode === unitCode,
            );

          return match ? [[id, { id: match.id, name: match.name }]] : [];
        },
      ),
    );
  }
}
