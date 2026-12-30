import { randomBytes, randomUUID } from 'node:crypto';

import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';

import { CLOUD_PRNT_PATH, printerProblemOf } from './cloud-prnt.js';
import type { PrinterCredentialsDto, PrinterDto } from './dto/printer.dto.js';

import {
  type PrintEntry,
  type PrintResult,
  parsePrintResults,
  SERVER_DIRECT_PRINT_PATH,
  toPrintRequest,
} from './server-direct-print.js';
import { digestHa1, nonceIssuedAt } from './utils/digest-auth.js';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import type { Printer, PrinterPurpose } from '../db/schema/printers.js';
import { printer as printerTable } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

// 比印表機自己的輪詢間隔再晚這麼久還沒來，就視為離線
export const PRINTER_OFFLINE_AFTER_MS = 60_000;

const POLL_GAP_SAMPLES = 5;
const INT4_MAX = 2 ** 31 - 1;

export type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

export interface PrintJobSource {
  /** 回傳這次要交給印表機的工作，回傳前要已記為送出 */
  poll(printer: Printer): Promise<PrintEntry[]>;
  /** 回傳不屬於這個來源的結果，交給同一台印表機的下一個來源 */
  report(printer: Printer, results: PrintResult[]): Promise<PrintResult[]>;
}

/** 印表機實際的輪詢間隔：取中位數，斷線後第一次來的超長間隔不會拉高門檻 */
export const pollIntervalOf = (gaps: number[] | null): number | null => {
  if (!gaps?.length) return null;

  return gaps.toSorted((a, b) => a - b)[Math.floor(gaps.length / 2)];
};

export const isOnline = ({
  lastSeenAt,
  pollGapsMs,
}: Pick<Printer, 'lastSeenAt' | 'pollGapsMs'>) =>
  !!lastSeenAt &&
  Date.now() - lastSeenAt.getTime() <=
    (pollIntervalOf(pollGapsMs) ?? 0) + PRINTER_OFFLINE_AFTER_MS;

@Injectable()
export class PrintersService {
  private readonly logger = new Logger(PrintersService.name);
  private readonly urls: Record<PrinterPurpose, string>;
  private readonly sources = new Map<PrinterPurpose, PrintJobSource[]>();

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    configService: ConfigService,
  ) {
    const urlOf = (path: string) =>
      new URL(
        `/api/${path}`,
        configService.getOrThrow<string>('BETTER_AUTH_URL'),
      ).toString();
    this.urls = {
      invoice: urlOf(SERVER_DIRECT_PRINT_PATH),
      label: urlOf(CLOUD_PRNT_PATH),
    };
  }

  registerSource(purpose: PrinterPurpose, source: PrintJobSource): void {
    this.sources.set(purpose, [...(this.sources.get(purpose) ?? []), source]);
  }

  toDto(printer: Printer): PrinterDto {
    return {
      createdAt: printer.createdAt,
      id: printer.id,
      isDefault: printer.isDefault,
      lastSeenAt: printer.lastSeenAt,
      name: printer.name,
      online: isOnline(printer),
      pollIntervalMs: pollIntervalOf(printer.pollGapsMs),
      problem: printerProblemOf(printer.statusCode),
      purpose: printer.purpose,
      url: this.urls[printer.purpose],
      username: printer.username,
    };
  }

  findOrganizationId(organizationSlug: string): Promise<string> {
    return getOrganizationIdBySlug(this.db, organizationSlug);
  }

  async listOffline(purpose?: PrinterPurpose): Promise<Printer[]> {
    return (
      await this.db.query.printer.findMany({
        where: and(
          purpose && eq(printerTable.purpose, purpose),
          or(
            isNull(printerTable.lastSeenAt),
            lt(
              printerTable.lastSeenAt,
              new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS),
            ),
          ),
        ),
      })
    ).filter((printer) => !isOnline(printer));
  }

  findByUsername(username: string): Promise<Printer | undefined> {
    return this.db.query.printer.findFirst({
      where: eq(printerTable.username, username),
    });
  }

  // 同一 nonce 的 nc 要遞增、換 nonce 只能換更新簽發的，否則截到的請求可在 nonce 效期內重放
  async acceptNonceCount(
    printer: Printer,
    nonce: string,
    nc: number,
  ): Promise<boolean> {
    if (nc > INT4_MAX) return false;

    const accepted = await this.db
      .update(printerTable)
      .set({ digestNc: nc, digestNonce: nonce })
      .where(
        and(
          eq(printerTable.id, printer.id),
          or(
            isNull(printerTable.digestNonce),
            and(
              eq(printerTable.digestNonce, nonce),
              lt(printerTable.digestNc, nc),
            ),
            sql`split_part(${printerTable.digestNonce}, '.', 1)::bigint < ${nonceIssuedAt(nonce)}`,
          ),
        ),
      )
      .returning({ id: printerTable.id });

    return accepted.length > 0;
  }

  /** 建立印表機；一店每種用途只有一台，已有時重設它的帳密（舊帳密立即失效） */
  async register(
    tx: Tx,
    organizationId: string,
    purpose: PrinterPurpose,
  ): Promise<{ password: string; printer: Printer }> {
    const username = `biru-${randomBytes(6).toString('hex')}`;
    const password = randomBytes(18).toString('base64url');
    const credentials = {
      digestHa1: digestHa1(username, password),
      lastSeenAt: null,
      pollGapsMs: null,
      statusCode: null,
      username,
    };

    const [created] = await tx
      .insert(printerTable)
      .values({
        ...credentials,
        id: randomUUID(),
        isDefault: purpose === 'label',
        organizationId,
        purpose,
      })
      .onConflictDoUpdate({
        set: credentials,
        target: printerTable.organizationId,
        targetWhere:
          purpose === 'label'
            ? sql`${printerTable.isDefault}`
            : sql`${printerTable.purpose} = 'invoice'`,
      })
      .returning();

    return { password, printer: created };
  }

  toCredentialsDto(
    printer: Printer,
    password: string,
    queuedCount: number,
  ): PrinterCredentialsDto {
    return Object.assign(this.toDto(printer), { password, queuedCount });
  }

  async recordPoll(
    printer: Printer,
    statusCode: string | null = null,
  ): Promise<void> {
    const now = new Date();

    await this.db
      .update(printerTable)
      .set({
        lastSeenAt: now,
        // 輪詢間隔是從上一次通訊結束起算，所以距上次聯絡的時間就是間隔
        pollGapsMs: printer.lastSeenAt
          ? [
              ...(printer.pollGapsMs ?? []),
              Math.min(now.getTime() - printer.lastSeenAt.getTime(), INT4_MAX),
            ].slice(-POLL_GAP_SAMPLES)
          : printer.pollGapsMs,
        statusCode,
      })
      .where(eq(printerTable.id, printer.id));
  }

  async poll(printer: Printer): Promise<string> {
    await this.recordPoll(printer);

    // 一個來源失敗時仍要送出其他來源的工作，它們已記為送出
    const polled = await Promise.allSettled(
      (this.sources.get(printer.purpose) ?? []).map((source) =>
        source.poll(printer),
      ),
    );
    const entries = polled.flatMap((result) =>
      result.status === 'fulfilled' ? result.value : [],
    );

    for (const result of polled) {
      if (result.status === 'fulfilled') continue;
      if (!entries.length) throw result.reason;

      this.logger.error(
        `印表機 ${printer.username} 的一個列印來源取工作失敗`,
        result.reason instanceof Error
          ? result.reason.stack
          : String(result.reason),
      );
    }

    return toPrintRequest(entries);
  }

  async report(printer: Printer, responseFile: string): Promise<void> {
    await this.db
      .update(printerTable)
      .set({ lastSeenAt: new Date() })
      .where(eq(printerTable.id, printer.id));

    let results = parsePrintResults(responseFile);
    for (const source of this.sources.get(printer.purpose) ?? [])
      results = await source.report(printer, results);

    for (const { code, printJobId, success } of results)
      this.logger.warn(
        `印表機 ${printer.username} 回報了不在途的列印工作 ${printJobId}（${success ? '成功' : code}）`,
      );
  }
}
