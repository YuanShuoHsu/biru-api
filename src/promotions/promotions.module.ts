import { Module } from '@nestjs/common';

import { AdminPromotionsController } from './admin-promotions.controller.js';
import { OrganizationPromotionsController } from './organization-promotions.controller.js';
import { PromotionsService } from './promotions.service.js';

@Module({
  controllers: [AdminPromotionsController, OrganizationPromotionsController],
  providers: [PromotionsService],
})
export class PromotionsModule {}
