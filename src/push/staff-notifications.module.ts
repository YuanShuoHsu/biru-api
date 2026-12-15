import { Module } from '@nestjs/common';

import { EventsModule } from '../events/events.module.js';
import { PrintersModule } from '../printers/printers.module.js';

import { NotificationsModule } from './notifications.module.js';
import { StaffNotificationsService } from './staff-notifications.service.js';

@Module({
  imports: [EventsModule, NotificationsModule, PrintersModule],
  providers: [StaffNotificationsService],
  exports: [StaffNotificationsService],
})
export class StaffNotificationsModule {}
