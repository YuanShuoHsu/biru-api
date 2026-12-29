import { Module } from '@nestjs/common';

import { AdminAnnouncementsController } from './admin-announcements.controller.js';
import { AdminHandbookController } from './admin-handbook.controller.js';
import { AnnouncementsController } from './announcements.controller.js';
import { AnnouncementsService } from './announcements.service.js';
import { HandbookController } from './handbook.controller.js';
import { HandbookService } from './handbook.service.js';
import { HandoverNotesController } from './handover-notes.controller.js';
import { HandoverNotesService } from './handover-notes.service.js';

@Module({
  controllers: [
    AdminAnnouncementsController,
    AdminHandbookController,
    AnnouncementsController,
    HandbookController,
    HandoverNotesController,
  ],
  providers: [AnnouncementsService, HandbookService, HandoverNotesService],
})
export class BulletinModule {}
