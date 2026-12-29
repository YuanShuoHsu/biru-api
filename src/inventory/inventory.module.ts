import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { MailsModule } from '../mails/mails.module.js';

import { IngredientImportService } from './ingredient-import.service.js';
import { IngredientIncidentsService } from './ingredient-incidents.service.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import {
  AdminIngredientTraceController,
  IngredientTraceController,
} from './ingredient-trace.controller.js';
import { IngredientTraceCsvService } from './ingredient-trace-csv.service.js';
import { IngredientTraceService } from './ingredient-trace.service.js';
import { IngredientsController } from './ingredients.controller.js';
import { IngredientsService } from './ingredients.service.js';
import { InventoryImportsController } from './inventory-imports.controller.js';
import { InventoryNotificationsService } from './inventory-notifications.service.js';
import { InventoryTransactionCsvService } from './inventory-transaction-csv.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { InventoryTransfersController } from './inventory-transfers.controller.js';
import { InventoryTransfersService } from './inventory-transfers.service.js';
import { MenuStockService } from './menu-stock.service.js';
import { MenuItemInventoryController } from './menu-item-inventory.controller.js';
import { OrganizationInventoryController } from './organization-inventory.controller.js';
import { PurchaseOrderPdfService } from './purchase-order-pdf.service.js';
import { PurchaseOrdersController } from './purchase-orders.controller.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { RecipeImportService } from './recipe-import.service.js';
import { RecipePdfService } from './recipe-pdf.service.js';
import { RecipeRatioTextService } from './recipe-ratio-text.service.js';
import { RecipesController } from './recipes.controller.js';
import { RecipesService } from './recipes.service.js';
import { SupplierBillNotificationsService } from './supplier-bill-notifications.service.js';
import { SupplierBillsController } from './supplier-bills.controller.js';
import { SupplierBillsService } from './supplier-bills.service.js';
import { SupplierImportService } from './supplier-import.service.js';
import { SuppliersController } from './suppliers.controller.js';
import { SuppliersService } from './suppliers.service.js';
import { TakeawayPackagingController } from './takeaway-packaging.controller.js';
import { TakeawayPackagingService } from './takeaway-packaging.service.js';

@Module({
  imports: [ImagesModule, MailsModule],
  controllers: [
    AdminIngredientTraceController,
    IngredientTraceController,
    OrganizationInventoryController,
    IngredientsController,
    InventoryImportsController,
    InventoryTransfersController,
    MenuItemInventoryController,
    PurchaseOrdersController,
    RecipesController,
    SupplierBillsController,
    SuppliersController,
    TakeawayPackagingController,
  ],
  providers: [
    IngredientImportService,
    IngredientIncidentsService,
    IngredientPriceHistoryService,
    IngredientTraceCsvService,
    IngredientTraceService,
    IngredientsService,
    InventoryNotificationsService,
    InventoryTransactionCsvService,
    InventoryTransactionsService,
    InventoryTransfersService,
    MenuStockService,
    PurchaseOrderPdfService,
    PurchaseOrdersService,
    RecipeImportService,
    RecipePdfService,
    RecipeRatioTextService,
    RecipesService,
    SupplierBillNotificationsService,
    SupplierBillsService,
    SupplierImportService,
    SuppliersService,
    TakeawayPackagingService,
  ],
  exports: [
    IngredientPriceHistoryService,
    InventoryNotificationsService,
    InventoryTransactionsService,
    MenuStockService,
    PurchaseOrdersService,
    RecipesService,
    SupplierBillNotificationsService,
  ],
})
export class InventoryModule {}
