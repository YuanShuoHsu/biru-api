import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';

import { EquipmentNotificationsService } from './equipment-notifications.service.js';
import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';

@Module({
  imports: [MailsModule],
  controllers: [EquipmentController],
  providers: [EquipmentService, EquipmentNotificationsService],
  exports: [EquipmentNotificationsService],
})
export class EquipmentModule {}
