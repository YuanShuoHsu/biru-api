import { Module } from '@nestjs/common';

import { ChecklistRunCsvService } from './checklist-run-csv.service.js';
import { ChecklistRunsController } from './checklist-runs.controller.js';
import { ChecklistRunsService } from './checklist-runs.service.js';
import { ChecklistTemplatesController } from './checklist-templates.controller.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';

@Module({
  controllers: [ChecklistTemplatesController, ChecklistRunsController],
  providers: [
    ChecklistTemplatesService,
    ChecklistRunsService,
    ChecklistRunCsvService,
  ],
})
export class ChecklistsModule {}
