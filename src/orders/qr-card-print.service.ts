import { Inject, Injectable, Logger } from '@nestjs/common';

import { asc, eq, inArray, sql } from 'drizzle-orm';

import type { Language } from '../db/schema/enums.js';
import type { Printer } from '../db/schema/printers.js';
import { qrCardPrintJob } from '../db/schema/qr-card-prints.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { claimPrintJobs, reportPrintJobs } from '../printers/print-jobs.js';
import {
  type PrintJobSource,
  PrintersService,
} from '../printers/printers.service.js';
import {
  newPrintJobId,
  type PrintEntry,
  type PrintResult,
} from '../printers/server-direct-print.js';

import { assertDriveThruAvailable } from './drive-thru.js';
import { assertInvoicePrinterOnline } from './online-invoice-printer.js';
import type { ModeTokenOrderMode } from './order-qr-token.js';
import { createQrCardSlips } from './qr-card-slip.js';
import { type QrCardStore, QrCardsService } from './qr-cards.service.js';

type QrCardPrintJob = typeof qrCardPrintJob.$inferSelect;
type QrCardKey = Pick<QrCardPrintJob, 'card' | 'lang' | 'tableNumber'>;

// 桌數多時要分好幾次輪詢才印得完，期限要比印完全部桌號久
export const QR_CARD_PRINT_EXPIRES_MS = 30 * 60 * 1000;

// 每張是一整張點陣圖，一次給太多會讓同一台印表機的發票等太久
const MAX_JOBS_PER_POLL = 5;

const IN_FLIGHT = sql`${qrCardPrintJob.status} in ('queued', 'sent')`;

@Injectable()
export class QrCardPrintService implements PrintJobSource {
  private readonly logger = new Logger(QrCardPrintService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    printersService: PrintersService,
    private readonly qrCardsService: QrCardsService,
  ) {
    printersService.registerSource('invoice', this);
  }

  async enqueueDineInTables(
    organizationId: string,
    tableNumber: number | undefined,
    lang: Language,
  ): Promise<void> {
    const store = await this.qrCardsService.storeOf(organizationId);

    await this.enqueue(
      store,
      this.qrCardsService
        .tableNumbersOf(store, tableNumber)
        .map((table) => ({ card: 'dineIn', lang, tableNumber: table })),
    );
  }

  async enqueueOrderMode(
    organizationId: string,
    card: ModeTokenOrderMode,
    lang: Language,
  ): Promise<void> {
    const store = await this.qrCardsService.storeOf(organizationId);
    assertDriveThruAvailable(store, card);

    await this.enqueue(store, [{ card, lang, tableNumber: null }]);
  }

  async enqueueWaitlist(organizationId: string, lang: Language): Promise<void> {
    await this.enqueue(await this.qrCardsService.storeOf(organizationId), [
      { card: 'waitlist', lang, tableNumber: null },
    ]);
  }

  private async enqueue(store: QrCardStore, keys: QrCardKey[]): Promise<void> {
    // 印不出來的字或放不下的版面要當場告訴店員，不能等印表機來拉才失敗
    this.cardSlip(store, keys[keys.length - 1]);

    await assertInvoicePrinterOnline(this.db, store.id);

    const now = Date.now();
    const isTable = keys[0].card === 'dineIn';

    await this.db
      .insert(qrCardPrintJob)
      .values(
        keys.map((key, index) => ({
          ...key,
          createdAt: new Date(now + index),
          id: newPrintJobId(),
          organizationId: store.id,
        })),
      )
      .onConflictDoUpdate({
        set: { createdAt: sql`excluded.created_at` },
        target: [
          qrCardPrintJob.organizationId,
          qrCardPrintJob.lang,
          isTable ? qrCardPrintJob.tableNumber : qrCardPrintJob.card,
        ],
        targetWhere: isTable
          ? sql`${qrCardPrintJob.card} = 'dineIn' and ${IN_FLIGHT}`
          : sql`${qrCardPrintJob.card} <> 'dineIn' and ${IN_FLIGHT}`,
      });
  }

  private cardSlip(
    store: QrCardStore,
    { card, lang, tableNumber }: QrCardKey,
    slipOf = createQrCardSlips(store.name, lang),
  ): string {
    if (card === 'waitlist')
      return slipOf(this.qrCardsService.waitlist(store, lang));
    if (card !== 'dineIn')
      return slipOf(this.qrCardsService.orderMode(store, card, lang));

    const [table] = this.qrCardsService.tableNumbersOf(
      store,
      tableNumber ?? undefined,
    );
    return slipOf(this.qrCardsService.dineInTable(store, table, lang));
  }

  async poll({ organizationId }: Printer): Promise<PrintEntry[]> {
    const ids = await claimPrintJobs(this.db, qrCardPrintJob, organizationId, {
      expiresMs: QR_CARD_PRINT_EXPIRES_MS,
      limit: MAX_JOBS_PER_POLL,
    });
    if (!ids.length) return [];

    const [store, jobs] = await Promise.all([
      this.qrCardsService.storeOf(organizationId),
      this.db.query.qrCardPrintJob.findMany({
        where: inArray(qrCardPrintJob.id, ids),
        orderBy: asc(qrCardPrintJob.createdAt),
      }),
    ]);

    const slips = new Map(
      [...new Set(jobs.map(({ lang }) => lang))].map((lang) => [
        lang,
        createQrCardSlips(store.name, lang),
      ]),
    );
    const entries: PrintEntry[] = [];

    for (const job of jobs) {
      try {
        entries.push({
          id: job.id,
          receipt: this.cardSlip(store, job, slips.get(job.lang)),
        });
      } catch (error) {
        // 排隊期間桌數或 Wi-Fi 改了，這張已經印不出來
        this.logger.error(
          `QR 小單 ${job.id} 無法產生，取消列印`,
          error instanceof Error ? error.stack : String(error),
        );
        await this.db
          .update(qrCardPrintJob)
          .set({ finishedAt: new Date(), status: 'cancelled' })
          .where(eq(qrCardPrintJob.id, job.id));
      }
    }

    return entries;
  }

  report(
    { organizationId }: Printer,
    results: PrintResult[],
  ): Promise<PrintResult[]> {
    return reportPrintJobs(this.db, qrCardPrintJob, organizationId, results);
  }
}
