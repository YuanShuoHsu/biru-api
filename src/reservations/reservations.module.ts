import { Module } from '@nestjs/common';

import { OrdersModule } from '../orders/orders.module.js';

import { MyReservationsController } from './my-reservations.controller.js';
import { ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({
  imports: [OrdersModule],
  controllers: [ReservationsController, MyReservationsController],
  providers: [ReservationsService],
  exports: [ReservationsService],
})
export class ReservationsModule {}
