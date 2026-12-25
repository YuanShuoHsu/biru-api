import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';

import { AdminCatalogController } from './admin-catalog.controller.js';
import { CatalogImportService } from './catalog-import.service.js';
import { CatalogImportsController } from './catalog-imports.controller.js';
import { CatalogMediaUploadsController } from './catalog-media-uploads.controller.js';
import { CatalogMenuEventsService } from './catalog-menu-events.service.js';
import { CatalogService } from './catalog.service.js';
import { StoreCatalogImagesController } from './store-catalog-images.controller.js';
import { StoreCatalogController } from './store-catalog.controller.js';
import { StoreCatalogService } from './store-catalog.service.js';
import { StoreExclusiveCatalogController } from './store-exclusive-catalog.controller.js';

@Module({
  imports: [ImagesModule, InventoryModule],
  controllers: [
    AdminCatalogController,
    CatalogImportsController,
    CatalogMediaUploadsController,
    StoreCatalogController,
    StoreExclusiveCatalogController,
    StoreCatalogImagesController,
  ],
  providers: [
    CatalogImportService,
    CatalogMenuEventsService,
    CatalogService,
    StoreCatalogService,
  ],
})
export class CatalogModule {}
