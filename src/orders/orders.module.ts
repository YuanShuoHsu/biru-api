import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MailsModule } from '../mails/mails.module.js';
import { PointsModule } from '../points/points.module.js';
import { PrintersModule } from '../printers/printers.module.js';
import { NotificationsModule } from '../push/notifications.module.js';
import { TabletsModule } from '../tablets/tablets.module.js';

import { CheckoutDefaultsService } from './checkout-defaults.service.js';
import { DineInTablesController } from './dine-in-tables.controller.js';
import { FrequentItemsService } from './frequent-items.service.js';
import { MenuItemSalesController } from './menu-item-sales.controller.js';
import { MenuItemSalesService } from './menu-item-sales.service.js';
import { OrderModesController } from './order-modes.controller.js';
import { OrderCancelNotificationsService } from './order-cancel-notifications.service.js';
import { OrderCsvService } from './order-csv.service.js';
import { OrderDetailPrintService } from './order-detail-print.service.js';
import { OrderFiringService } from './order-firing.service.js';
import { OrderNotificationsService } from './order-notifications.service.js';
import { OrderPickupNotificationsService } from './order-pickup-notifications.service.js';
import { OrderRefundNotificationsService } from './order-refund-notifications.service.js';
import { OrderReviewNotificationsService } from './order-review-notifications.service.js';
import { OrderPricingModule } from './order-pricing.module.js';
import { OrderQrController } from './order-qr.controller.js';
import { OrderQrService } from './order-qr.service.js';
import { OrderReviewRepliesController } from './order-review-replies.controller.js';
import { OrderReviewsController } from './order-reviews.controller.js';
import { OrderReviewsService } from './order-reviews.service.js';
import { OrderStatsController } from './order-stats.controller.js';
import { OrderStatsService } from './order-stats.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';
import { PurchasedTodayService } from './purchased-today.service.js';
import { QrCardPdfService } from './qr-card-pdf.service.js';
import { QrCardPrintService } from './qr-card-print.service.js';
import { QrCardsService } from './qr-cards.service.js';
import { UserCheckoutDefaultsController } from './user-checkout-defaults.controller.js';
import { UserFrequentItemsController } from './user-frequent-items.controller.js';
import { UserOrdersController } from './user-orders.controller.js';
import { UserPurchasedTodayController } from './user-purchased-today.controller.js';

@Module({
  imports: [
    CouponsModule,
    InventoryModule,
    MailsModule,
    NotificationsModule,
    OrderPricingModule,
    PointsModule,
    PrintersModule,
    TabletsModule,
  ],
  controllers: [
    DineInTablesController,
    MenuItemSalesController,
    OrderModesController,
    OrderQrController,
    OrderReviewRepliesController,
    OrderReviewsController,
    OrderStatsController,
    OrdersController,
    UserCheckoutDefaultsController,
    UserFrequentItemsController,
    UserOrdersController,
    UserPurchasedTodayController,
  ],
  providers: [
    CheckoutDefaultsService,
    FrequentItemsService,
    MenuItemSalesService,
    OrderCancelNotificationsService,
    OrderCsvService,
    OrderDetailPrintService,
    OrderFiringService,
    OrderNotificationsService,
    OrderPickupNotificationsService,
    OrderRefundNotificationsService,
    OrderReviewNotificationsService,
    OrderQrService,
    OrderReviewsService,
    OrderStatsService,
    OrdersService,
    PrepEstimateService,
    PurchasedTodayService,
    QrCardPdfService,
    QrCardPrintService,
    QrCardsService,
  ],
  exports: [
    MenuItemSalesService,
    OrderNotificationsService,
    OrderQrService,
    OrdersService,
    PrepEstimateService,
    QrCardPdfService,
    QrCardPrintService,
  ],
})
export class OrdersModule {}
