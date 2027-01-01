import { Module } from '@nestjs/common';

import { MyVouchersController } from './my-vouchers.controller.js';
import { MyVouchersService } from './my-vouchers.service.js';

@Module({
  controllers: [MyVouchersController],
  providers: [MyVouchersService],
})
export class VouchersModule {}
