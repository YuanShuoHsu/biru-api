import { Inject, Injectable } from '@nestjs/common';

import { and, eq, isNotNull, lt } from 'drizzle-orm';

import { orderLabelJob } from '../db/schema/order-labels.js';
import type { Printer } from '../db/schema/printers.js';
import { printer as printerTable } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  type CloudPrntPoll,
  isDownloadFailedCode,
  isPrintedCode,
  isReady,
  parseStatusCode,
} from '../printers/cloud-prnt.js';
import type {
  PrinterCredentialsDto,
  PrinterDto,
} from '../printers/dto/printer.dto.js';
import { PrintersService } from '../printers/printers.service.js';
import {
  parseBasicAuthorization,
  verifyPassword,
} from '../printers/utils/basic-auth.js';

import type { LabelPrinterStatusDto } from './dto/label-printer.dto.js';
import { OrderLabelsService } from './order-labels.service.js';

// mC-Label2 為 300 dpi
// https://www.starasia.com.hk/Download/Manual/mc-label2_spc_en.pdf
const DOTS_PER_MM = 300 / 25.4;

// 官方建議拿到圖後約 60 秒沒有結果就視為逾時
// https://www.starasia.com/Download/Manual/IFBD-HI01X_CloudPRNT_for_Developer_Rev16.pdf
export const LABEL_RESULT_TIMEOUT_MS = 60_000;

@Injectable()
export class LabelPrinterService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly orderLabelsService: OrderLabelsService,
    private readonly printersService: PrintersService,
  ) {}

  async getPrinter(organizationId: string): Promise<PrinterDto | null> {
    const printer = await this.findPrinter(organizationId);

    return printer ? this.printersService.toDto(printer) : null;
  }

  async getStatus(organizationId: string): Promise<LabelPrinterStatusDto> {
    const printer = await this.getPrinter(organizationId);

    return {
      configured: !!printer,
      lastSeenAt: printer?.lastSeenAt ?? null,
      online: !!printer?.online,
      problem: printer?.problem ?? null,
    };
  }

  async register(organizationId: string): Promise<PrinterCredentialsDto> {
    const { password, printer } = await this.db.transaction((tx) =>
      this.printersService.register(tx, organizationId, 'label'),
    );

    return this.printersService.toCredentialsDto(printer, password, 0);
  }

  async remove(organizationId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .delete(printerTable)
        .where(
          and(
            eq(printerTable.organizationId, organizationId),
            eq(printerTable.purpose, 'label'),
          ),
        );
      await tx
        .update(orderLabelJob)
        .set({ finishedAt: new Date(), status: 'cancelled' })
        .where(
          and(
            eq(orderLabelJob.organizationId, organizationId),
            eq(orderLabelJob.status, 'queued'),
          ),
        );
      await tx
        .update(orderLabelJob)
        .set({ status: 'unknown' })
        .where(this.sentIn(organizationId));
    });
  }

  async authenticate(authorization: string | undefined) {
    const credentials = parseBasicAuthorization(authorization);
    const printer =
      credentials &&
      (await this.printersService.findByUsername(credentials.username));

    return printer?.purpose === 'label' &&
      verifyPassword(credentials!, printer.digestHa1)
      ? printer
      : null;
  }

  /** 回傳要標籤機接著來拿的工作 */
  async poll(
    printer: Printer,
    { printingInProgress, statusCode }: CloudPrntPoll,
  ): Promise<string | null> {
    const { organizationId } = printer;
    const sent = this.sentIn(organizationId);
    await this.printersService.recordPoll(printer, statusCode);

    // 缺紙、開蓋時標籤機不會送結果，恢復後要重新拿同一張
    // https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/protocol-reference/http-method-reference/job-confirmation-delete/index.html
    if (!isReady(statusCode)) {
      await this.db
        .update(orderLabelJob)
        .set({ errorCode: statusCode })
        .where(sent);
      return null;
    }
    if (printingInProgress) return null;

    await this.db
      .update(orderLabelJob)
      .set({ sentAt: null, status: 'queued' })
      .where(and(sent, isNotNull(orderLabelJob.errorCode)));
    await this.db
      .update(orderLabelJob)
      .set({ status: 'unknown' })
      .where(
        and(
          sent,
          lt(
            orderLabelJob.sentAt,
            new Date(Date.now() - LABEL_RESULT_TIMEOUT_MS),
          ),
        ),
      );
    const [waiting] = await this.db
      .select({ id: orderLabelJob.id })
      .from(orderLabelJob)
      .where(sent)
      .limit(1);

    return waiting ? null : this.orderLabelsService.next(organizationId);
  }

  take({ organizationId }: Printer, jobId: string): Promise<Buffer | null> {
    return this.orderLabelsService.take(organizationId, jobId, DOTS_PER_MM);
  }

  confirm(
    { organizationId }: Printer,
    jobId: string,
    code: string,
  ): Promise<void> {
    return this.orderLabelsService.report(organizationId, {
      errorCode: parseStatusCode(code) ?? undefined,
      id: jobId,
      outcome: isPrintedCode(code)
        ? 'printed'
        : isDownloadFailedCode(code)
          ? 'notStarted'
          : 'unknown',
    });
  }

  private sentIn(organizationId: string) {
    return and(
      eq(orderLabelJob.organizationId, organizationId),
      eq(orderLabelJob.status, 'sent'),
    );
  }

  private findPrinter(organizationId: string) {
    return this.db.query.printer.findFirst({
      where: and(
        eq(printerTable.organizationId, organizationId),
        eq(printerTable.purpose, 'label'),
      ),
    });
  }
}
