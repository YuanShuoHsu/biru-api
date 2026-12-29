import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';

import { AdminPartnerCommissionPlansController } from './admin-partner-commission-plans.controller.js';
import { AdminPartnersController } from './admin-partners.controller.js';
import { PartnerCodesController } from './partner-codes.controller.js';
import { PartnerCodesService } from './partner-codes.service.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';
import { PartnersService } from './partners.service.js';

@Module({
  imports: [CouponsModule],
  controllers: [
    AdminPartnerCommissionPlansController,
    AdminPartnersController,
    PartnerCodesController,
  ],
  providers: [
    PartnerCodesService,
    PartnerCommissionPlansService,
    PartnersService,
  ],
})
export class PartnersModule {}
