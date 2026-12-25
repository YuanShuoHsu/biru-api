import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformMidnight,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import {
  invoice,
  invoiceReconciliation,
  type InvoiceReconciliationDifference,
} from '../db/schema/invoices.js';
import { order } from '../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { GetIssueListEcpayInvoice } from '../ecpay/dto/get-issue-list-ecpay.dto.js';
import type { EcpayCredentials } from '../ecpay/services/ecpay-payment-merchant.service.js';
import { EcpayInvoiceMerchantService } from '../ecpay/services/ecpay-invoice-merchant.service.js';
import { EcpayGetIssueListService } from '../ecpay/services/ecpay-get-issue-list.service.js';
import {
  EcpayRejectedError,
  fromEcpayDateTime,
  QUERY_INTERVAL_MS,
  sleep,
} from '../ecpay/utils/ecpay.js';

import { periodRange, salesAmount } from './invoice-period-report.service.js';

const currentAndPreviousPeriods = (now: Date): string[] => {
  const local = toPlatformTime(now);
  const month = local.getUTCMonth();
  const currentStart = month - (month % 2);

  return [currentStart, currentStart - 2].map((start) =>
    new Date(Date.UTC(local.getUTCFullYear(), start, 1))
      .toISOString()
      .slice(0, 7),
  );
};

const isCancelled = (row: GetIssueListEcpayInvoice) =>
  row.IIS_Issue_Status === '0';

const isVoided = (row: GetIssueListEcpayInvoice) =>
  isCancelled(row) || row.IIS_Invalid_Status === '1';

const emptyResult = () => ({
  biruCount: 0,
  biruAmount: 0,
  ecpayCount: 0,
  ecpayAmount: 0,
  differences: [] as InvoiceReconciliationDifference[],
});

interface MerchantStores {
  credentials: EcpayCredentials;
  merchantId: string | null;
  organizationIds: string[];
}

type StoreResult = ReturnType<typeof emptyResult>;

const addEcpay = (result: StoreResult, row: GetIssueListEcpayInvoice) => {
  if (isVoided(row)) return;

  result.ecpayCount += 1;
  result.ecpayAmount += row.IIS_Sales_Amount;
};

@Injectable()
export class InvoiceReconciliationService {
  private readonly logger = new Logger(InvoiceReconciliationService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly issueList: EcpayGetIssueListService,
    private readonly invoiceMerchants: EcpayInvoiceMerchantService,
  ) {}

  async reconcile(now = new Date()): Promise<number> {
    let differences = 0;

    for (const [index, period] of currentAndPreviousPeriods(now).entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        differences += await this.reconcilePeriod(period, now);
      } catch (error) {
        this.logger.error(`和綠界核對 ${period} 期發票失敗`, error);
      }
    }

    return differences;
  }

  private async reconcilePeriod(period: string, now: Date): Promise<number> {
    const { since, until } = periodRange(period);
    const checkedUntil = new Date(
      Math.min(until.getTime(), platformMidnight(now.getTime())),
    );
    if (checkedUntil <= since) return 0;

    const issuedInRange = and(
      inArray(invoice.status, ['issued', 'voided']),
      isNotNull(invoice.invoiceNumber),
      gte(invoice.invoiceDate, utcTimestampParam(since)),
      lt(invoice.invoiceDate, utcTimestampParam(checkedUntil)),
    );

    const results = new Map<string, StoreResult>();
    const failed = new Set<string>();
    for (const [index, merchant] of (
      await this.listMerchants(issuedInRange)
    ).entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      const issuedByMerchant = and(
        merchant.merchantId === null
          ? isNull(invoice.merchantId)
          : eq(invoice.merchantId, merchant.merchantId),
        issuedInRange,
      );
      try {
        // 兩邊記錄的開立時間可能跨日：前後各多查一天來配對，再以 Biru 的開立日決定歸哪一期
        const listed = await this.issueList.listIssued(
          merchant.credentials,
          platformDateString(new Date(since.getTime() - DAY_MS)),
          platformDateString(checkedUntil),
        );
        await this.compare(
          results,
          merchant.organizationIds,
          listed,
          issuedByMerchant,
          (at) => Boolean(at && at >= since && at < checkedUntil),
        );
      } catch (error) {
        if (
          error instanceof EcpayRejectedError &&
          !(await this.db.$count(invoice, issuedByMerchant))
        ) {
          this.logger.warn(
            `綠界沒有特店 ${merchant.credentials.merchantId} ${period} 期的發票清單：${error.message}`,
          );
          continue;
        }

        this.logger.error(
          `和綠界核對特店 ${merchant.credentials.merchantId} ${period} 期發票失敗`,
          error,
        );
        // 期中換過特店的門市要兩個特店都查到才算數，缺一個就保留上次的結果
        for (const id of merchant.organizationIds) failed.add(id);
      }
    }

    let differences = 0;
    for (const [organizationId, result] of results) {
      if (failed.has(organizationId)) continue;

      result.differences.sort((a, b) =>
        a.invoiceNumber.localeCompare(b.invoiceNumber),
      );
      differences += result.differences.length;

      const values = {
        ...result,
        checkedThrough: platformDateString(
          new Date(checkedUntil.getTime() - DAY_MS),
        ),
        checkedAt: now,
      };
      await this.db
        .insert(invoiceReconciliation)
        .values({ id: randomUUID(), organizationId, period, ...values })
        .onConflictDoUpdate({
          target: [
            invoiceReconciliation.organizationId,
            invoiceReconciliation.period,
          ],
          set: values,
        });
    }

    return differences;
  }

  private async listMerchants(
    issuedInRange: ReturnType<typeof and>,
  ): Promise<MerchantStores[]> {
    const merchants = new Map<string | null, MerchantStores>(
      (await this.invoiceMerchants.listInUse()).map(
        ({ credentials, storeMerchantId, stores }) => [
          storeMerchantId,
          {
            credentials,
            merchantId: storeMerchantId,
            organizationIds: stores.map(({ id }) => id),
          },
        ],
      ),
    );

    const issuers = await this.db
      .selectDistinct({
        merchantId: invoice.merchantId,
        organizationId: order.sellerId,
      })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(issuedInRange);
    for (const { merchantId, organizationId } of issuers) {
      const merchant = merchants.get(merchantId) ?? {
        credentials: await this.invoiceMerchants.get(merchantId),
        merchantId,
        organizationIds: [],
      };
      merchants.set(merchantId, merchant);
      if (!merchant.organizationIds.includes(organizationId))
        merchant.organizationIds.push(organizationId);
    }

    return [...merchants.values()];
  }

  private async compare(
    results: Map<string, StoreResult>,
    organizationIds: string[],
    listed: GetIssueListEcpayInvoice[],
    issuedByMerchant: ReturnType<typeof and>,
    isInRange: (at: Date | null) => boolean,
  ): Promise<void> {
    // 綠界註銷重開會沿用同一個號碼，要以沒註銷的那張為準
    const ecpayByNumber = new Map(
      [
        ...listed.filter(isCancelled),
        ...listed.filter((row) => !isCancelled(row)),
      ].map((row) => [row.IIS_Number, row]),
    );
    const recorded = await this.db
      .select({
        organizationId: order.sellerId,
        orderId: order.id,
        confirmationNumber: order.confirmationNumber,
        invoiceNumber: invoice.invoiceNumber,
        relateNumber: invoice.relateNumber,
        invoiceDate: invoice.invoiceDate,
        status: invoice.status,
        amount: salesAmount.mapWith(Number),
      })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(
        or(
          issuedByMerchant,
          // 用單一陣列參數：inArray 每個值一個參數，張數多時會超過 Postgres 的 65535 上限
          sql`${invoice.invoiceNumber} = any(${sql.param([...ecpayByNumber.keys()])}::text[])`,
          sql`${invoice.relateNumber} = any(${sql.param(listed.map((row) => row.IIS_Relate_Number))}::text[])`,
        ),
      );
    const biruNumbers = new Set(recorded.map((row) => row.invoiceNumber));
    const biruByRelateNumber = new Map(
      recorded.flatMap((row) =>
        row.relateNumber ? [[row.relateNumber, row] as const] : [],
      ),
    );

    const resultOf = (organizationId: string) => {
      const result = results.get(organizationId) ?? emptyResult();
      results.set(organizationId, result);
      return result;
    };

    for (const id of organizationIds) resultOf(id);

    for (const row of recorded) {
      if (!row.invoiceNumber || !isInRange(row.invoiceDate)) continue;

      const result = resultOf(row.organizationId);
      const found = ecpayByNumber.get(row.invoiceNumber);
      const difference = {
        invoiceNumber: row.invoiceNumber,
        orderId: row.orderId,
        confirmationNumber: row.confirmationNumber,
        biruAmount: row.amount,
        ecpayAmount: found?.IIS_Sales_Amount ?? null,
        biruVoided: row.status === 'voided',
        ecpayVoided: found ? isVoided(found) : null,
      };

      if (!difference.biruVoided) {
        result.biruCount += 1;
        result.biruAmount += row.amount;
      }
      if (!found) {
        result.differences.push({ kind: 'missingInEcpay', ...difference });
        continue;
      }

      addEcpay(result, found);
      if (difference.biruAmount !== difference.ecpayAmount)
        result.differences.push({ kind: 'amountMismatch', ...difference });
      if (difference.biruVoided !== difference.ecpayVoided)
        result.differences.push({ kind: 'statusMismatch', ...difference });
    }

    const unmatched: InvoiceReconciliationDifference[] = [];
    for (const row of ecpayByNumber.values()) {
      if (
        biruNumbers.has(row.IIS_Number) ||
        isCancelled(row) ||
        !isInRange(fromEcpayDateTime(row.IIS_Create_Date))
      )
        continue;

      const related = biruByRelateNumber.get(row.IIS_Relate_Number);
      const difference: InvoiceReconciliationDifference = {
        kind: 'missingInBiru',
        invoiceNumber: row.IIS_Number,
        orderId: related?.orderId ?? null,
        confirmationNumber: related?.confirmationNumber ?? null,
        biruAmount: null,
        ecpayAmount: row.IIS_Sales_Amount,
        biruVoided: null,
        ecpayVoided: isVoided(row),
      };
      if (!related) {
        unmatched.push(difference);
        continue;
      }

      const result = resultOf(related.organizationId);
      addEcpay(result, row);
      result.differences.push(difference);
    }

    for (const id of organizationIds)
      resultOf(id).differences.push(...unmatched);
  }
}
