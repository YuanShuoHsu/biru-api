import { Module } from '@nestjs/common';

import { CouponsModule } from '../coupons/coupons.module.js';

import { MyVouchersController } from './my-vouchers.controller.js';
import { MyVouchersService } from './my-vouchers.service.js';

@Module({
  imports: [CouponsModule],
  controllers: [MyVouchersController],
  providers: [MyVouchersService],
})
export class VouchersModule {}
