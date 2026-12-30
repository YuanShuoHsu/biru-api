import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Interval } from '@nestjs/schedule';

import { and, eq, gte, inArray, isNull } from 'drizzle-orm';

import {
  deliveryOrder,
  type DeliveryPlatform,
  deliveryPlatformEnum,
  deliveryPlatformStore,
} from '../db/schema/delivery-platforms.js';
import { order } from '../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';

import { DeliveryOrdersService } from './delivery-orders.service.js';
import { DeliveryOrderRejectedError } from './delivery-platform-order.js';
import {
  type FoodpandaOrder,
  FoodpandaService,
  toFoodpandaDeliveryOrder,
} from './foodpanda.service.js';
import { UberEatsService } from './uber-eats.service.js';

const READY_RETRY_MS = 60 * 1000;
const READY_RETRY_WINDOW_MS = 3 * 60 * 60 * 1000;

@Injectable()
export class DeliveryPlatformsService {
  private readonly logger = new Logger(DeliveryPlatformsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly deliveryOrdersService: DeliveryOrdersService,
    private readonly foodpandaService: FoodpandaService,
    private readonly uberEatsService: UberEatsService,
  ) {}

  availablePlatforms(): DeliveryPlatform[] {
    const services = {
      Foodpanda: this.foodpandaService,
      UberEats: this.uberEatsService,
    };

    return deliveryPlatformEnum.enumValues.filter(
      (platform) => services[platform].isAvailable,
    );
  }

  async receiveUberOrder(
    externalStoreId: string,
    externalOrderId: string,
  ): Promise<void> {
    const organizationId = await this.findEnabledStore(
      'UberEats',
      externalStoreId,
    );
    if (!organizationId) return;

    const existing = await this.deliveryOrdersService.find(
      'UberEats',
      externalOrderId,
    );
    if (existing?.acceptedAt) return;

    try {
      const { orderId, pickupTime } =
        existing ??
        (await this.deliveryOrdersService.receive(
          organizationId,
          await this.uberEatsService.findOrder(externalOrderId),
        ));

      await this.uberEatsService.accept(externalOrderId, {
        orderId,
        readyAt: pickupTime,
      });
      await this.deliveryOrdersService.markAccepted(orderId);
    } catch (error) {
      if (!(error instanceof DeliveryOrderRejectedError)) throw error;

      this.logger.error(
        `Uber Eats 訂單 ${externalOrderId} 無法成立，已婉拒：${error.message}`,
      );
      await this.uberEatsService.deny(externalOrderId, error.reason);
    }
  }

  async receiveFoodpandaOrder(
    externalStoreId: string,
    found: FoodpandaOrder,
  ): Promise<string | null> {
    const organizationId = await this.findEnabledStore(
      'Foodpanda',
      externalStoreId,
    );
    if (!organizationId) return null;

    const { orderId } = await this.deliveryOrdersService.receive(
      organizationId,
      toFoodpandaDeliveryOrder(externalStoreId, found),
    );

    return orderId;
  }

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async onStatusUpdated({
    orderId,
    orderStatus,
  }: OrderStatusUpdatedEvent): Promise<void> {
    if (
      orderStatus === 'OrderPickupAvailable' &&
      this.availablePlatforms().length
    )
      await this.sendReady(orderId);
  }

  // 沒送成功的每分鐘再送一次，外送員才不會空等；只有設了金鑰的環境會送
  @Interval(READY_RETRY_MS)
  async retryReady(): Promise<void> {
    if (this.availablePlatforms().length) await this.sendReady();
  }

  private async sendReady(orderId?: string): Promise<void> {
    try {
      const unsent = await this.db
        .select({
          externalOrderId: deliveryOrder.externalOrderId,
          orderId: deliveryOrder.orderId,
          platform: deliveryOrder.platform,
        })
        .from(deliveryOrder)
        .innerJoin(order, eq(order.id, deliveryOrder.orderId))
        .where(
          and(
            inArray(deliveryOrder.platform, this.availablePlatforms()),
            isNull(deliveryOrder.readySentAt),
            gte(
              deliveryOrder.createdAt,
              new Date(Date.now() - READY_RETRY_WINDOW_MS),
            ),
            eq(order.orderStatus, 'OrderPickupAvailable'),
            orderId ? eq(order.id, orderId) : undefined,
          ),
        );

      for (const found of unsent) await this.sendOneReady(found);
    } catch (error) {
      this.logger.error(error);
    }
  }

  private async sendOneReady({
    externalOrderId,
    orderId,
    platform,
  }: {
    externalOrderId: string;
    orderId: string;
    platform: DeliveryPlatform;
  }): Promise<void> {
    try {
      await (platform === 'UberEats'
        ? this.uberEatsService.markReady(externalOrderId)
        : this.foodpandaService.markReady(externalOrderId));
      await this.db
        .update(deliveryOrder)
        .set({ readySentAt: new Date() })
        .where(eq(deliveryOrder.orderId, orderId));
    } catch (error) {
      this.logger.error(
        `訂單 ${orderId} 的備妥通知沒送到 ${platform}，稍後重送`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async findEnabledStore(
    platform: DeliveryPlatform,
    externalStoreId: string,
  ): Promise<string | null> {
    const [found] = await this.db
      .select({ organizationId: deliveryPlatformStore.organizationId })
      .from(deliveryPlatformStore)
      .where(
        and(
          eq(deliveryPlatformStore.platform, platform),
          eq(deliveryPlatformStore.externalStoreId, externalStoreId),
          eq(deliveryPlatformStore.isEnabled, true),
        ),
      );
    if (!found)
      this.logger.warn(`${platform} 門市 ${externalStoreId} 沒有綁定或沒啟用`);

    return found?.organizationId ?? null;
  }
}
