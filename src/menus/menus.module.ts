import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { LocalPricingService } from './local-pricing.service.js';
import { MenuPdfService } from './menu-pdf.service.js';
import { PublicMenusController } from './menus-public.controller.js';
import { PublicMenusService } from './menus-public.service.js';
import { MenusController } from './menus.controller.js';
import { MenusService } from './menus.service.js';
import { StoreMenuController } from './store-menu.controller.js';

@Module({
  imports: [ImagesModule, InventoryModule, OrdersModule],
  controllers: [MenusController, PublicMenusController, StoreMenuController],
  providers: [
    LocalPricingService,
    MenuPdfService,
    MenusService,
    PublicMenusService,
  ],
  exports: [MenusService, PublicMenusService],
})
export class MenusModule {}
