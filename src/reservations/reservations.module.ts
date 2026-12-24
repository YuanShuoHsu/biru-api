import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PrintersModule } from '../printers/printers.module.js';

import { AdminReservationsController } from './admin-reservations.controller.js';
import { AdminReservationsService } from './admin-reservations.service.js';
import { MyReservationsController } from './my-reservations.controller.js';
import { ReservationNotificationsService } from './reservation-notifications.service.js';
import { ReservationSlipsService } from './reservation-slips.service.js';
import { ReservationsController } from './reservations.controller.js';
import { ReservationsService } from './reservations.service.js';

@Module({
  imports: [MailsModule, OrdersModule, PrintersModule],
  controllers: [
    AdminReservationsController,
    ReservationsController,
    MyReservationsController,
  ],
  providers: [
    AdminReservationsService,
    ReservationsService,
    ReservationNotificationsService,
    ReservationSlipsService,
  ],
  exports: [
    AdminReservationsService,
    ReservationsService,
    ReservationNotificationsService,
    ReservationSlipsService,
  ],
})
export class ReservationsModule {}
