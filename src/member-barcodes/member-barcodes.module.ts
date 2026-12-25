import { Module } from '@nestjs/common';

import { OrderPricingModule } from '../orders/order-pricing.module.js';
import { CouponsModule } from '../coupons/coupons.module.js';
import { PointsModule } from '../points/points.module.js';
import { TabletsModule } from '../tablets/tablets.module.js';

import { MemberBarcodeRedemptionsController } from './member-barcode-redemptions.controller.js';
import { MemberBarcodesService } from './member-barcodes.service.js';
import { MyMemberBarcodeController } from './my-member-barcode.controller.js';
import { MyTabletApprovalsController } from './my-tablet-approvals.controller.js';
import { TabletMemberApprovalsController } from './tablet-member-approvals.controller.js';
import { TabletMemberApprovalsService } from './tablet-member-approvals.service.js';
import { TabletMemberBenefitsService } from './tablet-member-benefits.service.js';
import { TabletMemberGrantsController } from './tablet-member-grants.controller.js';

@Module({
  imports: [CouponsModule, OrderPricingModule, PointsModule, TabletsModule],
  controllers: [
    MemberBarcodeRedemptionsController,
    MyMemberBarcodeController,
    MyTabletApprovalsController,
    TabletMemberApprovalsController,
    TabletMemberGrantsController,
  ],
  providers: [
    MemberBarcodesService,
    TabletMemberApprovalsService,
    TabletMemberBenefitsService,
  ],
})
export class MemberBarcodesModule {}
