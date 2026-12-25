import { GetGovInvoiceWordSettingEcpayInvoiceInfoDto } from '../dto/get-gov-invoice-word-setting-ecpay.dto.js';
import {
  GetInvoiceWordSettingEcpayInvoiceInfoDto,
  GetInvoiceWordSettingEcpayUseStatus,
} from '../dto/get-invoice-word-setting-ecpay.dto.js';

import {
  INVOICE_TERMS,
  SyncInvoiceWordSettingResultDto,
  toInvoiceTerm,
} from '../dto/sync-invoice-word-setting-result.dto.js';

import { EcpayAddInvoiceWordSettingService } from './ecpay-add-invoice-word-setting.service.js';
import { EcpayGetGovInvoiceWordSettingService } from './ecpay-get-gov-invoice-word-setting.service.js';
import { EcpayGetInvoiceWordSettingService } from './ecpay-get-invoice-word-setting.service.js';
import {
  EcpayInvoiceAlertsService,
  type InvoiceNumberRangeIssue,
} from './ecpay-invoice-alerts.service.js';
import {
  EcpayInvoiceMerchantService,
  type InvoiceMerchantInUse,
} from './ecpay-invoice-merchant.service.js';
import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';
import { EcpayUpdateInvoiceWordStatusService } from './ecpay-update-invoice-word-status.service.js';

import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import {
  DAY_MS,
  platformMonthStart,
  toPlatformTime,
} from '../../common/constants/timezone.js';

type WordKey = string;

const wordKey = (info: {
  InvoiceEnd: string;
  InvoiceHeader: string;
  InvoiceStart: string;
  InvoiceTerm: number;
  InvType: string;
}): WordKey =>
  [
    info.InvoiceTerm,
    info.InvType,
    info.InvoiceHeader,
    info.InvoiceStart,
    info.InvoiceEnd,
  ].join('|');

const timestamp = (): number => Math.floor(Date.now() / 1000);

const NEXT_YEAR_LOOKAHEAD_FROM_MONTH = 11;

const LOW_REMAINING_NUMBERS = 200;
const LOW_REMAINING_RATIO = 0.2;

// 財政部在雙月 18 日配下一期的號碼
// https://support.ecpay.com.tw/8426/
const NEXT_TERM_CHECK_DAYS = 10;

const ALERT_AFTER_FAILURES = 2;

type TermStock = { capacity: number; inUse: boolean; remaining: number };
type StockByTerm = Map<string, TermStock>;

const termKey = (rocYear: number | string, term: number): string =>
  `${rocYear}-${term}`;

const periodText = (rocYear: number, term: number): string =>
  `${rocYear + 1911}/${String(term * 2 - 1).padStart(2, '0')}-${String(term * 2).padStart(2, '0')}`;

const termsOf = (now: Date) => {
  const local = toPlatformTime(now);
  const year = local.getUTCFullYear();
  const rocYear = year - 1911;
  const term = Math.floor(local.getUTCMonth() / 2) + 1;

  return {
    current: { rocYear, term },
    month: local.getUTCMonth() + 1,
    next:
      term === INVOICE_TERMS.length
        ? { rocYear: rocYear + 1, term: 1 }
        : { rocYear, term: term + 1 },
    nextStartsAt: platformMonthStart(year, term * 2),
  };
};

const rangeSize = (info: { InvoiceEnd: string; InvoiceStart: string }) =>
  Number(info.InvoiceEnd) - Number(info.InvoiceStart) + 1;

@Injectable()
export class EcpaySyncInvoiceWordSettingsService {
  private readonly logger = new Logger(
    EcpaySyncInvoiceWordSettingsService.name,
  );

  constructor(
    private readonly ecpayGetGovInvoiceWordSettingService: EcpayGetGovInvoiceWordSettingService,
    private readonly ecpayGetInvoiceWordSettingService: EcpayGetInvoiceWordSettingService,
    private readonly ecpayAddInvoiceWordSettingService: EcpayAddInvoiceWordSettingService,
    private readonly ecpayUpdateInvoiceWordStatusService: EcpayUpdateInvoiceWordStatusService,
    private readonly ecpayInvoiceAlertsService: EcpayInvoiceAlertsService,
    private readonly ecpayInvoiceMerchantService: EcpayInvoiceMerchantService,
  ) {}

  private running = false;
  private readonly consecutiveFailures = new Map<string, number>();

  @Cron(CronExpression.EVERY_HOUR, { disabled: !CRON_ENABLED })
  async syncScheduled(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      const now = new Date();
      for (const merchant of await this.listOpenMerchants())
        await this.syncMerchant(merchant, now);
    } catch (error) {
      this.logger.error('字軌同步失敗', error);
    } finally {
      this.running = false;
    }
  }

  async sync(): Promise<SyncInvoiceWordSettingResultDto[]> {
    const now = new Date();
    const results: SyncInvoiceWordSettingResultDto[] = [];
    const errors: unknown[] = [];

    for (const { credentials } of await this.listOpenMerchants())
      try {
        results.push(...(await this.run(credentials, now)).results);
      } catch (error) {
        errors.push(error);
      }
    // 一個特店失敗不影響其他特店同步，全部跑完再回報
    if (errors.length) throw errors[0];

    return results;
  }

  private async listOpenMerchants(): Promise<InvoiceMerchantInUse[]> {
    return (await this.ecpayInvoiceMerchantService.listInUse()).flatMap(
      (merchant) => {
        const stores = merchant.stores.filter(({ closedAt }) => !closedAt);

        return stores.length ? [{ ...merchant, stores }] : [];
      },
    );
  }

  private async syncMerchant(
    merchant: InvoiceMerchantInUse,
    now: Date,
  ): Promise<void> {
    const { merchantId } = merchant.credentials;
    try {
      const { results, stock } = await this.run(merchant.credentials, now);
      this.consecutiveFailures.delete(merchantId);

      const changed = results.filter(({ outcome }) =>
        ['added', 'enabled'].includes(outcome),
      );
      if (changed.length)
        this.logger.log(
          `特店 ${merchantId} 字軌同步：新增或啟用 ${changed.length} 段`,
        );

      await this.alertStock(merchant, stock, now);
    } catch (error) {
      this.logger.error(`特店 ${merchantId} 字軌同步失敗`, error);

      const failures = (this.consecutiveFailures.get(merchantId) ?? 0) + 1;
      this.consecutiveFailures.set(merchantId, failures);
      if (failures >= ALERT_AFTER_FAILURES)
        await this.alertSyncFailed(merchant, error, now);
    }
  }

  private async run(
    credentials: EcpayCredentials,
    now: Date,
  ): Promise<{
    results: SyncInvoiceWordSettingResultDto[];
    stock: StockByTerm;
  }> {
    const { current, month } = termsOf(now);
    const stock: StockByTerm = new Map();

    const results = await this.syncYear(
      credentials,
      String(current.rocYear),
      current.term,
      stock,
    );

    if (month >= NEXT_YEAR_LOOKAHEAD_FROM_MONTH)
      try {
        results.push(
          ...(await this.syncYear(
            credentials,
            String(current.rocYear + 1),
            1,
            stock,
          )),
        );
      } catch (error) {
        this.logger.warn(
          `特店 ${credentials.merchantId} 次年度字軌尚無法同步：${error instanceof Error ? error.message : String(error)}`,
        );
      }

    const failed = results.filter(({ outcome }) => outcome === 'failed');
    if (failed.length)
      this.logger.error(
        `特店 ${credentials.merchantId} 字軌同步有 ${failed.length} 筆失敗：${failed
          .map(
            ({ invoiceHeader, invoiceStart, message }) =>
              `${invoiceHeader}${invoiceStart} ${message}`,
          )
          .join('；')}`,
      );

    return { results, stock };
  }

  private async alertSyncFailed(
    merchant: InvoiceMerchantInUse,
    error: unknown,
    now: Date,
  ): Promise<void> {
    const { current } = termsOf(now);

    await this.ecpayInvoiceAlertsService.alertNumberRange(
      merchant,
      {
        kind: 'syncFailed',
        period: periodText(current.rocYear, current.term),
        reason: error instanceof Error ? error.message : String(error),
        remaining: 0,
      },
      now,
    );
  }

  private async alertStock(
    merchant: InvoiceMerchantInUse,
    stock: StockByTerm,
    now: Date,
  ): Promise<void> {
    const { current, next, nextStartsAt } = termsOf(now);
    const issue = (
      kind: InvoiceNumberRangeIssue['kind'],
      { rocYear, term }: { rocYear: number; term: number },
      remaining = 0,
    ) =>
      this.ecpayInvoiceAlertsService.alertNumberRange(
        merchant,
        { kind, period: periodText(rocYear, term), reason: null, remaining },
        now,
      );

    const currentStock = stock.get(termKey(current.rocYear, current.term));
    if (!currentStock?.inUse || currentStock.remaining <= 0)
      await issue('exhausted', current);
    else if (
      currentStock.remaining <=
      Math.min(
        LOW_REMAINING_NUMBERS,
        currentStock.capacity * LOW_REMAINING_RATIO,
      )
    )
      await issue('low', current, currentStock.remaining);

    if (
      nextStartsAt.getTime() - now.getTime() <= NEXT_TERM_CHECK_DAYS * DAY_MS &&
      !stock.get(termKey(next.rocYear, next.term))?.inUse
    )
      await issue('nextTermMissing', next);
  }

  private async syncYear(
    credentials: EcpayCredentials,
    rocYear: string,
    minimumTerm: number,
    stock: StockByTerm,
  ): Promise<SyncInvoiceWordSettingResultDto[]> {
    const {
      InvoiceInfo: govInvoiceInfo,
      RtnCode,
      RtnMsg,
    } = await this.ecpayGetGovInvoiceWordSettingService.getGovInvoiceWordSetting(
      credentials,
      {
        rocYear,
        timestamp: timestamp(),
      },
    );
    if (RtnCode !== 1) throw new Error(`${RtnCode} ${RtnMsg}`);

    const targets = govInvoiceInfo.filter(({ InvoiceTerm }) => {
      const term = Number(InvoiceTerm);
      if (!(INVOICE_TERMS as readonly number[]).includes(term)) {
        this.logger.warn(`綠界回傳未預期的期別 ${InvoiceTerm}，略過`);

        return false;
      }

      return term >= minimumTerm;
    });
    if (!targets.length) return [];

    const existingByKey = new Map<
      WordKey,
      GetInvoiceWordSettingEcpayInvoiceInfoDto
    >();

    for (const invoiceTerm of new Set(
      targets.map(({ InvoiceTerm }) => Number(InvoiceTerm)),
    )) {
      const { InvoiceInfo } =
        await this.ecpayGetInvoiceWordSettingService.getInvoiceWordSetting(
          credentials,
          {
            invoiceTerm,
            rocYear,
            timestamp: timestamp(),
          },
        );

      for (const info of InvoiceInfo) existingByKey.set(wordKey(info), info);
    }

    const results: SyncInvoiceWordSettingResultDto[] = [];

    for (const info of targets) {
      const existing = existingByKey.get(wordKey(info));
      const result = await this.syncOne(credentials, info, existing, rocYear);

      results.push(result);
      this.addStock(stock, rocYear, info, existing, result);
    }

    return results;
  }

  // 同一期只會有一段使用中，用完由綠界自動啟用下一段，所以未啟用的也算剩餘
  // https://support.ecpay.com.tw/8426/
  private addStock(
    stock: StockByTerm,
    rocYear: string,
    info: GetGovInvoiceWordSettingEcpayInvoiceInfoDto,
    existing: GetInvoiceWordSettingEcpayInvoiceInfoDto | undefined,
    { outcome, trackId }: SyncInvoiceWordSettingResultDto,
  ): void {
    if (!trackId && !existing) return;

    const capacity = rangeSize(info);
    const unused = Number(info.InvoiceEnd) - Number(existing?.InvoiceNo);
    const remaining =
      outcome === 'inUse' && Number.isFinite(unused)
        ? Math.min(unused, capacity)
        : outcome === 'skipped'
          ? 0
          : capacity;

    const key = termKey(rocYear, Number(info.InvoiceTerm));
    const term = stock.get(key) ?? { capacity: 0, inUse: false, remaining: 0 };
    stock.set(key, {
      capacity: term.capacity + capacity,
      inUse: term.inUse || !['failed', 'skipped'].includes(outcome),
      remaining: term.remaining + remaining,
    });
  }

  private async syncOne(
    credentials: EcpayCredentials,
    info: GetGovInvoiceWordSettingEcpayInvoiceInfoDto,
    existing: GetInvoiceWordSettingEcpayInvoiceInfoDto | undefined,
    rocYear: string,
  ): Promise<SyncInvoiceWordSettingResultDto> {
    const base = {
      merchantId: credentials.merchantId,
      invoiceEnd: info.InvoiceEnd,
      invoiceHeader: info.InvoiceHeader,
      invoiceStart: info.InvoiceStart,
      invoiceTerm: toInvoiceTerm(Number(info.InvoiceTerm)),
    };

    try {
      if (!existing) {
        const added =
          await this.ecpayAddInvoiceWordSettingService.addInvoiceWordSetting(
            credentials,
            {
              invoiceInfo: info,
              rocYear,
              timestamp: timestamp(),
            },
          );
        if (added.RtnCode !== 1)
          return { ...base, message: added.RtnMsg, outcome: 'failed' };

        const enabled = await this.enable(credentials, added.TrackID);

        return {
          ...base,
          ...enabled,
          ...(enabled.outcome === 'enabled' && { outcome: 'added' as const }),
        };
      }

      if (existing.UseStatus === GetInvoiceWordSettingEcpayUseStatus.InUse)
        return { ...base, outcome: 'inUse', trackId: existing.TrackID };

      if (existing.UseStatus !== GetInvoiceWordSettingEcpayUseStatus.NotEnabled)
        return { ...base, outcome: 'skipped', trackId: existing.TrackID };

      return { ...base, ...(await this.enable(credentials, existing.TrackID)) };
    } catch (error) {
      return {
        ...base,
        message: error instanceof Error ? error.message : String(error),
        outcome: 'failed',
      };
    }
  }

  private async enable(
    credentials: EcpayCredentials,
    trackId: string,
  ): Promise<
    Pick<SyncInvoiceWordSettingResultDto, 'message' | 'outcome' | 'trackId'>
  > {
    const updated =
      await this.ecpayUpdateInvoiceWordStatusService.updateInvoiceWordStatus(
        credentials,
        trackId,
      );

    return updated.RtnCode === 1
      ? { outcome: 'enabled', trackId }
      : { message: updated.RtnMsg, outcome: 'failed', trackId };
  }
}
