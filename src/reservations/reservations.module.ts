import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { MyReservationsController } from './my-reservations.controller.js';
import { ReservationNotificationsService } from './reservation-notifications.service.js';
import { ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({
  imports: [MailsModule, OrdersModule],
  controllers: [ReservationsController, MyReservationsController],
  providers: [ReservationsService, ReservationNotificationsService],
  exports: [ReservationsService, ReservationNotificationsService],
})
export class ReservationsModule {}
