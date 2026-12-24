import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';

import { asc, inArray } from 'drizzle-orm';

import { manualPrintJob } from '../db/schema/manual-prints.js';
import type { Printer } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { assertInvoicePrinterOnline } from '../orders/online-invoice-printer.js';

import type {
  CreateManualPrintJobDto,
  ManualPrintJobResponseDto,
} from './dto/manual-print-job.dto.js';
import { buildManualPrintSlip } from './manual-print-slip.js';
import { claimPrintJobs, reportPrintJobs } from './print-jobs.js';
import { type PrintJobSource, PrintersService } from './printers.service.js';
import {
  newPrintJobId,
  type PrintEntry,
  type PrintResult,
} from './server-direct-print.js';

// 店員在印表機旁等，隔太久才印出來已經沒人要拿
export const MANUAL_PRINT_EXPIRES_MS = 5 * 60 * 1000;

const MAX_JOBS_PER_POLL = 5;

@Injectable()
export class ManualPrintService
  implements OnApplicationBootstrap, PrintJobSource
{
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly printersService: PrintersService,
  ) {}

  // 其他來源都在 constructor 登記，等它們登記完，同一批列印才會先印發票
  onApplicationBootstrap(): void {
    this.printersService.registerSource('invoice', this);
  }

  async enqueue(
    organizationId: string,
    { copies, text }: CreateManualPrintJobDto,
    createdBy: string,
  ): Promise<ManualPrintJobResponseDto> {
    await assertInvoicePrinterOnline(this.db, organizationId);

    const id = newPrintJobId();
    await this.db
      .insert(manualPrintJob)
      .values({ copies, createdBy, id, organizationId, text });

    return { id };
  }

  async poll({ organizationId }: Printer): Promise<PrintEntry[]> {
    const ids = await claimPrintJobs(this.db, manualPrintJob, organizationId, {
      expiresMs: MANUAL_PRINT_EXPIRES_MS,
      limit: MAX_JOBS_PER_POLL,
    });
    if (!ids.length) return [];

    const jobs = await this.db
      .select({
        copies: manualPrintJob.copies,
        id: manualPrintJob.id,
        text: manualPrintJob.text,
      })
      .from(manualPrintJob)
      .where(inArray(manualPrintJob.id, ids))
      .orderBy(asc(manualPrintJob.createdAt));

    return jobs.map(({ copies, id, text }) => ({
      id,
      receipt: buildManualPrintSlip(text, copies),
    }));
  }

  report(
    { organizationId }: Printer,
    results: PrintResult[],
  ): Promise<PrintResult[]> {
    return reportPrintJobs(this.db, manualPrintJob, organizationId, results);
  }
}
