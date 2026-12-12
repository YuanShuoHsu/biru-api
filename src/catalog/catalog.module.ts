import { Module } from '@nestjs/common';

import { ImagesModule } from '../images/images.module.js';

import { AdminCatalogController } from './admin-catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { StoreCatalogController } from './store-catalog.controller.js';
import { StoreCatalogService } from './store-catalog.service.js';

@Module({
  imports: [ImagesModule],
  controllers: [AdminCatalogController, StoreCatalogController],
  providers: [CatalogService, StoreCatalogService],
})
export class CatalogModule {}
