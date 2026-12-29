import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { NotificationsModule } from '../push/notifications.module.js';
import { StaffNotificationsModule } from '../push/staff-notifications.module.js';

import { AdminChecklistTemplatesController } from './admin-checklist-templates.controller.js';
import { ChecklistRemindersService } from './checklist-reminders.service.js';
import { ChecklistRunCsvService } from './checklist-run-csv.service.js';
import { ChecklistRunsController } from './checklist-runs.controller.js';
import { ChecklistRunsService } from './checklist-runs.service.js';
import { ChecklistTemplatesController } from './checklist-templates.controller.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';

@Module({
  imports: [MailsModule, NotificationsModule, StaffNotificationsModule],
  controllers: [
    AdminChecklistTemplatesController,
    ChecklistTemplatesController,
    ChecklistRunsController,
  ],
  providers: [
    ChecklistTemplatesService,
    ChecklistRunsService,
    ChecklistRunCsvService,
    ChecklistRemindersService,
  ],
  exports: [ChecklistRemindersService],
})
export class ChecklistsModule {}
