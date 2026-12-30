import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';

import { EcpayModule } from '../ecpay/ecpay.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MenusModule } from '../menus/menus.module.js';
import { OrderPricingModule } from '../orders/order-pricing.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { DeliveryMenuSyncService } from './delivery-menu-sync.service.js';
import { DeliveryOrdersService } from './delivery-orders.service.js';
import { DeliveryPlatformStoresController } from './delivery-platform-stores.controller.js';
import { DeliveryPlatformStoresService } from './delivery-platform-stores.service.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import { FoodpandaWebhooksController } from './foodpanda-webhooks.controller.js';
import { FoodpandaService } from './foodpanda.service.js';
import { UberEatsWebhooksController } from './uber-eats-webhooks.controller.js';
import { UberEatsService } from './uber-eats.service.js';

const HTTP_TIMEOUT_MS = 10_000;

@Module({
  imports: [
    EcpayModule,
    HttpModule.register({ timeout: HTTP_TIMEOUT_MS }),
    InventoryModule,
    MenusModule,
    OrderPricingModule,
    OrdersModule,
  ],
  controllers: [
    DeliveryPlatformStoresController,
    FoodpandaWebhooksController,
    UberEatsWebhooksController,
  ],
  providers: [
    DeliveryMenuSyncService,
    DeliveryOrdersService,
    DeliveryPlatformStoresService,
    DeliveryPlatformsService,
    FoodpandaService,
    UberEatsService,
  ],
})
export class DeliveryPlatformsModule {}
