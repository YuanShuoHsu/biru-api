import { Module } from '@nestjs/common';

import { ManualPrintJobsController } from './manual-print-jobs.controller.js';
import { ManualPrintService } from './manual-print.service.js';
import { PrintersService } from './printers.service.js';
import { ServerDirectPrintController } from './server-direct-print.controller.js';

@Module({
  controllers: [ManualPrintJobsController, ServerDirectPrintController],
  providers: [ManualPrintService, PrintersService],
  exports: [PrintersService],
})
export class PrintersModule {}
