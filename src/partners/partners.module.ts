import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';

import { AdminPartnerCommissionPlansController } from './admin-partner-commission-plans.controller.js';
import { AdminPartnersController } from './admin-partners.controller.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { PartnersService } from './partners.service.js';

@Module({
  imports: [CouponsModule],
  controllers: [AdminPartnerCommissionPlansController, AdminPartnersController],
  providers: [PartnerCommissionPlansService, PartnersService],
})
export class PartnersModule {}
