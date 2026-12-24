import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';

import { AdminReservationsController } from './admin-reservations.controller.js';
import { AdminReservationsService } from './admin-reservations.service.js';
import { MyReservationsController } from './my-reservations.controller.js';
import { ReservationNotificationsService } from './reservation-notifications.service.js';
import { ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({
  imports: [MailsModule, OrdersModule],
  controllers: [
    AdminReservationsController,
    ReservationsController,
    MyReservationsController,
  ],
  providers: [
    AdminReservationsService,
    ReservationsService,
    ReservationNotificationsService,
  ],
  exports: [
    AdminReservationsService,
    ReservationsService,
    ReservationNotificationsService,
  ],
})
export class ReservationsModule {}
