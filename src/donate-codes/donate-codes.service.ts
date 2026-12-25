import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { asc, sql } from 'drizzle-orm';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { donateCode } from '../db/schema/index.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { DonateCodeResponseDto } from './dto/donate-code-response.dto.js';

const API_URL =
  'https://dataset.einvoice.nat.gov.tw/ods/portal/api/v1/DonateCodeList';
const PAGE_SIZE = 500;
const REFRESH_RETRY_MS = 10 * 60 * 1000;

@Injectable()
export class DonateCodesService implements OnModuleInit {
  private readonly logger = new Logger(DonateCodesService.name);
  private donateCodes: DonateCodeResponseDto[] = [];
  private refreshFailed = false;

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async onModuleInit() {
    await this.loadSaved();
    // 有存下的清單就不等電子發票平台，它沒回應時會拖住整個 API 的啟動
    const refreshed = this.refresh();
    if (!this.donateCodes.length) await refreshed;
  }

  // 先用上次存下的清單，電子發票平台維護或擋連線時重新部署也不會變成 503
  private async loadSaved() {
    try {
      const rows = await this.db
        .select()
        .from(donateCode)
        .orderBy(asc(donateCode.code));
      this.donateCodes = rows.map(({ code, name, shortName }) => ({
        donateCode: code,
        donateNm: name,
        ...(shortName ? { donateShortNm: shortName } : {}),
      }));
    } catch (err) {
      this.logger.error('讀取已存的捐贈碼失敗', err);
    }
  }

  private async save(entries: DonateCodeResponseDto[]) {
    const rows = [
      ...new Map(
        entries.map((entry) => [
          entry.donateCode,
          {
            code: entry.donateCode,
            name: entry.donateNm,
            shortName: entry.donateShortNm || null,
          },
        ]),
      ).values(),
    ];
    await this.db.transaction(async (tx) => {
      // local 與 stage 共用資料庫，兩邊同時更新時不交錯
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('donate_code', 0))`,
      );
      await tx.delete(donateCode);
      await tx.insert(donateCode).values(rows);
    });
  }

  @Cron('0 3 * * 1', { timeZone: PLATFORM_TIMEZONE })
  async refresh() {
    try {
      const entries: DonateCodeResponseDto[] = [];
      let offset = 0;

      while (true) {
        const url = `${API_URL}?limit=${PAGE_SIZE}&offset=${offset}`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const page: DonateCodeResponseDto[] = await res.json();
        entries.push(...page);

        if (page.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
      if (!entries.length) throw new Error('empty donate code list');

      this.donateCodes = entries;
      this.refreshFailed = false;
      this.logger.log(`已更新捐贈碼：${this.donateCodes.length} 筆`);
    } catch (err) {
      this.refreshFailed = true;
      this.logger.error('更新捐贈碼失敗', err);
      return;
    }

    try {
      await this.save(this.donateCodes);
    } catch (err) {
      this.logger.error('儲存捐贈碼失敗', err);
    }
  }

  // https://docs.nestjs.com/techniques/task-scheduling#declarative-intervals
  // 每個行程都要更新自己記憶體裡的清單，所以不受 CRON_ENABLED 限制；寫入資料庫的內容各環境相同，重複寫入無害
  @Interval(REFRESH_RETRY_MS)
  async retryFailedRefresh() {
    if (this.refreshFailed) await this.refresh();
  }

  getAll(): DonateCodeResponseDto[] {
    if (!this.donateCodes.length)
      throw new ServiceUnavailableException({
        error: 'Service Unavailable',
        code: 'donateCodesUnavailable',
        message:
          currentI18n()?.t('common.donateCodes.listUnavailable') ??
          'donateCodesUnavailable',
      });

    return this.donateCodes;
  }
}
