import { randomUUID } from 'crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  sql,
} from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import { platformDateString } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  partner,
  partnerCode,
  partnerOrder,
  partnerSettlement,
  partnerSettlementItem,
} from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { previousPeriod } from '../leaderboards/leaderboard-ranking.js';
import { COUNTED_AT } from '../orders/counted-orders.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';
import { PayrollRulesService } from '../payroll/payroll-rules.service.js';
import {
  type CsvColumn,
  csvTranslator,
  platformTime,
  toCsv,
} from '../reports/report-csv.service.js';

import type { PartnerSettlementDto } from './dto/partner-settlement.dto.js';
import {
  COMMISSION,
  SETTLED_COMMISSION,
  deductionsOf,
} from './partner-commissions.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './partner-errors.js';

const totalOf = ({
  carriedOver,
  clawback,
  commission,
}: Pick<
  typeof partnerSettlement.$inferSelect,
  'carriedOver' | 'clawback' | 'commission'
>) => commission + clawback + carriedOver;

const sumOf = (amounts: number[]) =>
  amounts.reduce((sum, amount) => sum + amount, 0);

@Injectable()
export class PartnerSettlementsService {
  private readonly logger = new Logger(PartnerSettlementsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly payrollRulesService: PayrollRulesService,
  ) {}

  async settlePreviousMonth(): Promise<number> {
    const month = previousPeriod();
    const partners = await this.db.select({ id: partner.id }).from(partner);

    let settled = 0;
    for (const { id } of partners)
      try {
        if (await this.settle(id, month)) settled++;
      } catch (error) {
        this.logger.error(`${month} 合作對象 ${id} 的分潤結算失敗`, error);
      }

    return settled;
  }

  private settle(partnerId: string, month: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const items = await tx
        .select({
          amount: sql<number>`${COMMISSION} - ${SETTLED_COMMISSION}`.mapWith(
            Number,
          ),
          orderId: partnerOrder.orderId,
        })
        .from(partnerOrder)
        .innerJoin(order, eq(order.id, partnerOrder.orderId))
        .innerJoin(partnerCode, eq(partnerCode.couponId, partnerOrder.couponId))
        .where(
          and(
            eq(partnerCode.partnerId, partnerId),
            lt(COUNTED_AT, utcTimestampParam(payrollPeriod(month).end)),
            ne(COMMISSION, SETTLED_COMMISSION),
          ),
        );
      if (!items.length) return false;

      const [previous] = await tx
        .select()
        .from(partnerSettlement)
        .where(
          and(
            eq(partnerSettlement.partnerId, partnerId),
            lt(partnerSettlement.month, month),
          ),
        )
        .orderBy(desc(partnerSettlement.month))
        .limit(1);
      const amounts = items.map(({ amount }) => amount);
      const [settlement] = await tx
        .insert(partnerSettlement)
        .values({
          carriedOver: previous ? Math.min(totalOf(previous), 0) : 0,
          clawback: sumOf(amounts.filter((amount) => amount < 0)),
          commission: sumOf(amounts.filter((amount) => amount > 0)),
          id: randomUUID(),
          month,
          partnerId,
        })
        .onConflictDoNothing()
        .returning({ id: partnerSettlement.id });
      if (!settlement) return false;

      await tx
        .insert(partnerSettlementItem)
        .values(
          items.map((item) => ({ ...item, settlementId: settlement.id })),
        );

      return true;
    });
  }

  private async rules(date: string) {
    return (await this.payrollRulesService.resolve(this.db, date.slice(0, 7)))
      ?.rules;
  }

  private async find(where: SQL | undefined): Promise<PartnerSettlementDto[]> {
    const [rows, rules] = await Promise.all([
      this.db
        .select({ partner, settlement: partnerSettlement })
        .from(partnerSettlement)
        .innerJoin(partner, eq(partner.id, partnerSettlement.partnerId))
        .where(where)
        .orderBy(
          desc(partnerSettlement.month),
          asc(partner.name),
          asc(partner.id),
        ),
      this.rules(platformDateString(new Date())),
    ]);

    return rows.map(({ partner, settlement }) => {
      const payable = Math.max(totalOf(settlement), 0);
      const estimate = rules && deductionsOf(payable, partner, rules);
      const withholdingTax =
        settlement.withholdingTax ?? estimate?.withholdingTax ?? null;
      const healthSupplement =
        settlement.healthSupplement ?? estimate?.healthSupplement ?? null;

      return {
        carriedOver: settlement.carriedOver,
        clawback: settlement.clawback,
        commission: settlement.commission,
        currency: BRAND_CURRENCY,
        healthSupplement,
        id: settlement.id,
        month: settlement.month,
        netPay:
          withholdingTax === null || healthSupplement === null
            ? null
            : payable - withholdingTax - healthSupplement,
        paidOn: settlement.paidOn,
        partnerId: partner.id,
        partnerName: partner.name,
        payable,
        payeeType: settlement.payeeType ?? partner.payeeType,
        withholdingTax,
      };
    });
  }

  findAll(year: string): Promise<PartnerSettlementDto[]> {
    return this.find(like(partnerSettlement.month, `${year}-%`));
  }

  findByPartner(partnerId: string): Promise<PartnerSettlementDto[]> {
    return this.find(eq(partnerSettlement.partnerId, partnerId));
  }

  private async findOne(id: string): Promise<PartnerSettlementDto> {
    const [found] = await this.find(eq(partnerSettlement.id, id));
    if (!found) throw notFoundError('settlementNotFound');

    return found;
  }

  async pay(id: string, paidOn: string): Promise<PartnerSettlementDto> {
    if (paidOn > platformDateString(new Date()))
      throw badRequestError('paidOnInFuture');
    const { partnerId, payable } = await this.findOne(id);
    if (payable === 0) throw badRequestError('nothingToPay');
    const rules = await this.rules(paidOn);
    if (!rules) throw badRequestError('payrollRuleSetMissing');

    await this.db.transaction(async (tx) => {
      const [payee] = await tx
        .select()
        .from(partner)
        .where(eq(partner.id, partnerId))
        .for('share');
      const paid = await tx
        .update(partnerSettlement)
        .set({
          ...deductionsOf(payable, payee, rules),
          paidOn,
          payeeType: payee.payeeType,
          updatedAt: new Date(),
        })
        .where(
          and(eq(partnerSettlement.id, id), isNull(partnerSettlement.paidOn)),
        )
        .returning({ id: partnerSettlement.id });
      if (!paid.length) throw conflictError('alreadyPaid');
    });

    return this.findOne(id);
  }

  async cancelPayment(id: string): Promise<PartnerSettlementDto> {
    const cancelled = await this.db
      .update(partnerSettlement)
      .set({
        healthSupplement: null,
        paidOn: null,
        payeeType: null,
        updatedAt: new Date(),
        withholdingTax: null,
      })
      .where(
        and(eq(partnerSettlement.id, id), isNotNull(partnerSettlement.paidOn)),
      )
      .returning({ id: partnerSettlement.id });
    const found = await this.findOne(id);
    if (!cancelled.length) throw conflictError('notPaid');

    return found;
  }

  async exportAll(year: string): Promise<string> {
    const rows = await this.findAll(year);
    const { lang, t } = csvTranslator(this.i18n);
    const columns = [
      'month',
      'partner',
      'partnerPayeeType',
      'partnerCommission',
      'partnerClawback',
      'partnerCarriedOver',
      'partnerPayable',
      'partnerWithholdingTax',
      'partnerHealthSupplement',
      'partnerNetPay',
      'partnerPaidOn',
    ] satisfies CsvColumn[];

    return toCsv([
      columns.map(t),
      ...rows.map((row) => [
        row.month,
        row.partnerName,
        this.i18n.t(`common.partners.payeeTypes.${row.payeeType}`, { lang }),
        row.commission,
        row.clawback,
        row.carriedOver,
        row.payable,
        row.withholdingTax,
        row.healthSupplement,
        row.netPay,
        row.paidOn,
      ]),
    ]);
  }

  async exportItems(id: string): Promise<string> {
    await this.findOne(id);
    const rows = await this.db
      .select({
        amount: partnerSettlementItem.amount,
        confirmationNumber: order.confirmationNumber,
        countedAt: sql`${COUNTED_AT}`.mapWith(order.orderDate),
        organizationName: organization.name,
      })
      .from(partnerSettlementItem)
      .innerJoin(order, eq(order.id, partnerSettlementItem.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(eq(partnerSettlementItem.settlementId, id))
      .orderBy(asc(COUNTED_AT), asc(order.id));
    const { t } = csvTranslator(this.i18n);

    return toCsv([
      (
        [
          'orderNumber',
          'store',
          'paymentDate',
          'partnerCommission',
        ] satisfies CsvColumn[]
      ).map(t),
      ...rows.map((row) => [
        row.confirmationNumber,
        row.organizationName,
        platformTime(row.countedAt),
        row.amount,
      ]),
    ]);
  }
}
