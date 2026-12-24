import { Module } from '@nestjs/common';

import { TabletsModule } from '../tablets/tablets.module.js';

import { MemberBarcodeRedemptionsController } from './member-barcode-redemptions.controller.js';
import { MemberBarcodesService } from './member-barcodes.service.js';
import { MyMemberBarcodeController } from './my-member-barcode.controller.js';

@Module({
  imports: [TabletsModule],
  controllers: [MemberBarcodeRedemptionsController, MyMemberBarcodeController],
  providers: [MemberBarcodesService],
})
export class MemberBarcodesModule {}
