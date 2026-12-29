import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { DiningRulesController } from './dining-rules.controller.js';
import { DiningRulesService } from './dining-rules.service.js';
import { LocalPricingService } from './local-pricing.service.js';
import { MenuPdfService } from './menu-pdf.service.js';
import { PublicMenusController } from './menus-public.controller.js';
import { PublicMenusService } from './menus-public.service.js';
import { MenusController } from './menus.controller.js';
import { MenusService } from './menus.service.js';
import { StoreMenuController } from './store-menu.controller.js';

@Module({
  imports: [ImagesModule, InventoryModule, OrdersModule],
  controllers: [
    DiningRulesController,
    MenusController,
    PublicMenusController,
    StoreMenuController,
  ],
  providers: [
    DiningRulesService,
    LocalPricingService,
    MenuPdfService,
    MenusService,
    PublicMenusService,
  ],
  exports: [MenusService, PublicMenusService],
})
export class MenusModule {}
