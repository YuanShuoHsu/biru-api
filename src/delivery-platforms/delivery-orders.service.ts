import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { randomUUID } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { toInvoiceBuyer } from '../common/utils/invoices.js';
import {
  allocateDiscount,
  sumOrderItems,
} from '../common/utils/order-items.js';
import { catalogModifier } from '../db/schema/catalog.js';
import {
  deliveryOrder,
  deliveryPlatformStore,
  type DeliveryPlatform,
} from '../db/schema/delivery-platforms.js';
import { invoice } from '../db/schema/invoices.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import {
  LOW_STOCK_REACHED_EVENT,
  type LowStockReachedEvent,
} from '../events/low-stock-reached.event.js';
import {
  ORDER_FIRED_EVENT,
  type OrderFiredEvent,
} from '../events/order-fired.event.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';
import {
  InsufficientStockError,
  InventoryTransactionsService,
} from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { fireAtOf, firingSet } from '../orders/order-firing.js';
import {
  OrderPricingService,
  type ResolvedOrderItem,
} from '../orders/order-pricing.service.js';
import { orderPrepMinutes } from '../orders/prep-estimate.js';
import { PrepEstimateService } from '../orders/prep-estimate.service.js';

import {
  liftTemperatureOptions,
  modifierIdsOf,
  toOrderItemInput,
} from './delivery-platform-codes.js';
import {
  DeliveryOrderRejectedError,
  type DeliveryPlatformOrder,
} from './delivery-platform-order.js';
import { applyPlatformPrices } from './delivery-platform-prices.js';

const MINUTE_MS = 60 * 1000;

const ORDER_NUMBER_PREFIXES: Record<DeliveryPlatform, string> = {
  Foodpanda: 'FP',
  UberEats: 'UE',
};

const UNAVAILABLE_CODES = new Set<unknown>([
  'eligibleQuantityExceeded',
  'menuItemUnavailable',
  'menuItemUnavailableAtTime',
  'menuItemUnavailableForMode',
  'modifierUnavailable',
  'modifierUnavailableForMode',
]);

export interface ReceivedDeliveryOrder {
  acceptedAt: Date | null;
  orderId: string;
  pickupTime: Date | null;
}

const toRejection = (error: unknown): unknown => {
  if (error instanceof InsufficientStockError)
    return new DeliveryOrderRejectedError('itemUnavailable', '庫存不足');
  if (!(error instanceof HttpException) || error.getStatus() >= 500)
    return error;

  const response = error.getResponse();
  const code =
    typeof response === 'object' && 'code' in response ? response.code : null;

  return new DeliveryOrderRejectedError(
    UNAVAILABLE_CODES.has(code) ? 'itemUnavailable' : 'invalidOrder',
    error.message,
  );
};

const remarkOf = ({ items, note }: DeliveryPlatformOrder): string | null =>
  [
    note,
    ...items.map((item) => (item.note ? `${item.name}：${item.note}` : null)),
  ]
    .filter(Boolean)
    .join('\n') || null;

@Injectable()
export class DeliveryOrdersService {
  private readonly logger = new Logger(DeliveryOrdersService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayOrderRefundService: EcpayOrderRefundService,
    private readonly eventEmitter: EventEmitter2,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly menuStockService: MenuStockService,
    private readonly orderPricingService: OrderPricingService,
    private readonly prepEstimateService: PrepEstimateService,
  ) {}

  async find(
    platform: DeliveryPlatform,
    externalOrderId: string,
  ): Promise<ReceivedDeliveryOrder | undefined> {
    const [found] = await this.db
      .select({
        acceptedAt: deliveryOrder.acceptedAt,
        orderId: deliveryOrder.orderId,
        pickupTime: order.pickupTime,
      })
      .from(deliveryOrder)
      .innerJoin(order, eq(order.id, deliveryOrder.orderId))
      .where(
        and(
          eq(deliveryOrder.platform, platform),
          eq(deliveryOrder.externalOrderId, externalOrderId),
        ),
      );

    return found;
  }

  async receive(
    organizationId: string,
    received: DeliveryPlatformOrder,
  ): Promise<ReceivedDeliveryOrder> {
    const { externalOrderId, isAccepted, platform } = received;
    const existing = await this.find(platform, externalOrderId);
    if (existing) return existing;

    await this.menuStockService.resetDailyLimits(organizationId);
    const items = await this.resolveItems(organizationId, received);
    const prepMinutes = await this.prepEstimateService.prepMinutesWith(
      organizationId,
      orderPrepMinutes(items.map(({ leadTimeMinutes }) => leadTimeMinutes)),
    );

    const now = new Date();
    const readyAt = now.getTime() + prepMinutes * MINUTE_MS;
    const pickupTime = new Date(
      Math.max(readyAt, received.pickupAt?.getTime() ?? 0),
    );
    const firing = firingSet(fireAtOf(pickupTime, prepMinutes, now), now);
    const orderId = randomUUID();
    const acceptedAt = isAccepted ? now : null;

    try {
      const { lowStock, offerStockChanged } = await this.insert(
        organizationId,
        received,
        { acceptedAt, firing, items, now, orderId, pickupTime },
      );

      void this.menuStockService.refresh(organizationId, offerStockChanged);
      this.emitReceived(organizationId, orderId, {
        isFired: !!firing.firedAt,
        lowStock,
      });
    } catch (error) {
      // 平台同時重送時，另一個請求已經建好同一張單
      const duplicate = await this.find(platform, externalOrderId);
      if (duplicate) return duplicate;
      throw toRejection(error);
    }

    return { acceptedAt, orderId, pickupTime };
  }

  async markAccepted(orderId: string): Promise<void> {
    await this.db
      .update(deliveryOrder)
      .set({ acceptedAt: new Date() })
      .where(eq(deliveryOrder.orderId, orderId));
  }

  // 平台取消後款項不會撥給門市：整筆退款，連帶作廢發票並退回庫存
  async cancel(
    platform: DeliveryPlatform,
    reference: { externalOrderId: string } | { orderId: string },
    reason: string,
  ): Promise<void> {
    const [found] = await this.db
      .select({
        orderId: order.id,
        orderStatus: order.orderStatus,
        organizationSlug: organization.slug,
      })
      .from(deliveryOrder)
      .innerJoin(order, eq(order.id, deliveryOrder.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(
          eq(deliveryOrder.platform, platform),
          'orderId' in reference
            ? eq(deliveryOrder.orderId, reference.orderId)
            : eq(deliveryOrder.externalOrderId, reference.externalOrderId),
        ),
      );
    if (!found) {
      this.logger.warn(
        `${platform} 取消的訂單不在系統裡：${Object.values(reference)[0]}`,
      );
      return;
    }
    if (found.orderStatus === 'OrderReturned') return;

    await this.ecpayOrderRefundService.refundOrder(
      found.organizationSlug,
      found.orderId,
      { reason, reasonCode: 'other' },
    );
  }

  private async resolveItems(
    organizationId: string,
    received: DeliveryPlatformOrder,
  ): Promise<ResolvedOrderItem[]> {
    const { isAccepted } = received;
    const items = received.items.map(liftTemperatureOptions);
    const modifierIds = items.flatMap(({ options }) => modifierIdsOf(options));
    const groupIdOf = new Map(
      modifierIds.length
        ? (
            await this.db
              .select({
                groupId: catalogModifier.catalogModifierGroupId,
                id: catalogModifier.id,
              })
              .from(catalogModifier)
              .where(inArray(catalogModifier.id, modifierIds))
          ).map(({ groupId, id }) => [id, groupId])
        : [],
    );

    const inputs = items.map((item) => toOrderItemInput(item, groupIdOf));
    const resolved = await this.orderPricingService
      .resolveOrderItems(
        organizationId,
        inputs,
        'pickup',
        isAccepted ? null : new Date(),
        null,
        { isAccepted },
      )
      .catch((error: unknown) => {
        throw toRejection(error);
      });

    return resolved.map((line, index) =>
      applyPlatformPrices(line, items[index]),
    );
  }

  private insert(
    organizationId: string,
    received: DeliveryPlatformOrder,
    {
      acceptedAt,
      firing,
      items,
      now,
      orderId,
      pickupTime,
    }: {
      acceptedAt: Date | null;
      firing: ReturnType<typeof firingSet>;
      items: ResolvedOrderItem[];
      now: Date;
      orderId: string;
      pickupTime: Date;
    },
  ) {
    const { displayCode, externalOrderId, isAccepted, platform } = received;
    const subtotal = Math.round(sumOrderItems(items));
    const discount = Math.min(subtotal, Math.round(received.merchantDiscount));
    const itemDiscounts = allocateDiscount(
      discount,
      items.map((item) => sumOrderItems([item])),
    );

    return this.db.transaction(async (tx) => {
      await tx.insert(order).values({
        id: orderId,
        sellerId: organizationId,
        customer: {
          name: received.customerName,
          remark: remarkOf(received),
          telephone: received.customerPhone,
        },
        mode: 'pickup',
        // 外送員只知道平台的單號；加上前綴才不會和店內每天從 1 編的號碼相同
        orderNumber: `${ORDER_NUMBER_PREFIXES[platform]}-${displayCode}`,
        orderStatus: 'OrderProcessing',
        paymentDate: now,
        paymentMethod: platform,
        pickupTime,
        pointsSettledAt: now,
        subtotal: subtotal.toFixed(2),
        ...(discount > 0 && {
          discount: discount.toFixed(2),
          discountCurrency: items[0].priceCurrency,
        }),
        ...firing,
      });
      await tx.insert(deliveryOrder).values({
        acceptedAt,
        commissionRate: sql`(${tx
          .select({ commissionRate: deliveryPlatformStore.commissionRate })
          .from(deliveryPlatformStore)
          .where(
            and(
              eq(deliveryPlatformStore.organizationId, organizationId),
              eq(deliveryPlatformStore.platform, platform),
            ),
          )})`,
        externalOrderId,
        orderId,
        platform,
      });
      await tx.insert(orderItem).values(
        items.map((item, index) => ({
          id: item.id,
          addOns: item.addOns,
          catalogItemId: item.catalogItemId,
          cupSeal: item.cupSeal,
          discount: itemDiscounts[index].toFixed(2),
          menuItemId: item.menuItemId,
          menuItemName: item.menuItemName,
          modifiers: item.modifiers,
          orderId,
          orderQuantity: item.orderQuantity,
          priceCurrency: item.priceCurrency,
          servingTemperatureLevel: item.servingTemperatureLevel,
          sweetnessLevel: item.sweetnessLevel,
          unitPrice: item.unitPrice,
        })),
      );
      if (subtotal > discount)
        await tx.insert(invoice).values({
          id: randomUUID(),
          orderId,
          email: received.invoice.email,
          ...toInvoiceBuyer(received.invoice),
        });

      return this.inventoryTransactionsService.consume(orderId, tx, {
        enforceStock: !isAccepted,
      });
    });
  }

  private emitReceived(
    organizationId: string,
    orderId: string,
    {
      isFired,
      lowStock,
    }: { isFired: boolean; lowStock: LowStockReachedEvent['ingredients'] },
  ): void {
    this.eventEmitter.emit(ORDER_STATUS_UPDATED_EVENT, {
      orderId,
      orderStatus: 'OrderProcessing',
      organizationId,
    } satisfies OrderStatusUpdatedEvent);
    this.eventEmitter.emit(ORDER_PAID_EVENT, { orderId });
    if (isFired)
      this.eventEmitter.emit(ORDER_FIRED_EVENT, {
        orderId,
        organizationId,
      } satisfies OrderFiredEvent);
    if (lowStock.length)
      this.eventEmitter.emit(LOW_STOCK_REACHED_EVENT, {
        ingredients: lowStock,
        organizationId,
      } satisfies LowStockReachedEvent);
  }
}
