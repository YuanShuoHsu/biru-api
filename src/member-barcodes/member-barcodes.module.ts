import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';
import { PointsModule } from '../points/points.module.js';
import { TabletsModule } from '../tablets/tablets.module.js';

import { MemberBarcodeRedemptionsController } from './member-barcode-redemptions.controller.js';
import { MemberBarcodesService } from './member-barcodes.service.js';
import { MyMemberBarcodeController } from './my-member-barcode.controller.js';
import { TabletMemberBenefitsService } from './tablet-member-benefits.service.js';
import { TabletMemberGrantsController } from './tablet-member-grants.controller.js';

@Module({
  imports: [CouponsModule, PointsModule, TabletsModule],
  controllers: [
    MemberBarcodeRedemptionsController,
    MyMemberBarcodeController,
    TabletMemberGrantsController,
  ],
  providers: [MemberBarcodesService, TabletMemberBenefitsService],
})
export class MemberBarcodesModule {}
