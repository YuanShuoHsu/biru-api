import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, eq, lt } from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import type { Language } from '../db/schema/enums.js';
import { organizationInvoiceSetting } from '../db/schema/ecpay-merchants.js';
import { invoiceFilingReminder } from '../db/schema/invoices.js';
import { member, organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import type { InvoicePeriodReportResponseDto } from './dto/invoice-period-report.dto.js';
import {
  InvoicePeriodReportService,
  type TaxpayerStore,
} from './invoice-period-report.service.js';

const REPORTS_PAGE = '/reports';

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340080&flno=35
const FILING_DEADLINE_DAY = 15;

const previousPeriodOf = (now: Date) => {
  const local = toPlatformTime(now);
  const year = local.getUTCFullYear();
  const currentStart = local.getUTCMonth() - (local.getUTCMonth() % 2);
  const previousStart = new Date(Date.UTC(year, currentStart - 2, 1));
  const until = platformMonthStart(year, currentStart);

  return {
    period: previousStart.toISOString().slice(0, 7),
    since: platformMonthStart(year, currentStart - 2),
    until,
    deadline: new Date(until.getTime() + (FILING_DEADLINE_DAY - 1) * DAY_MS),
  };
};

interface TaxDates {
  taxDeregisteredOn: string | null;
  taxResumedOn: string | null;
  taxSuspendedFrom: string | null;
}

interface Taxpayer {
  recipient: { id: string; email: string; lang: Language };
  stores: (TaxpayerStore &
    TaxDates & {
      closedAt: Date | null;
      currency: string;
    })[];
}

// 停業前與復業後的營業期間都要申報，整期都在停業中才不用
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340080&flno=31
// https://law-out.mof.gov.tw/LawContent.aspx?id=GL010527
const isFilingRequired = (
  { taxDeregisteredOn, taxResumedOn, taxSuspendedFrom }: TaxDates,
  since: string,
  until: Date,
): boolean => {
  if (taxDeregisteredOn && taxDeregisteredOn < since) return false;
  if (!taxSuspendedFrom || taxSuspendedFrom >= since) return true;

  return Boolean(
    taxResumedOn &&
    taxResumedOn >= taxSuspendedFrom &&
    taxResumedOn < platformDateString(until),
  );
};

@Injectable()
export class InvoiceNotificationsService {
  private readonly logger = new Logger(InvoiceNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly invoicePeriodReport: InvoicePeriodReportService,
  ) {}

  async notifyFilingReminder(now = new Date()): Promise<number> {
    const { period, since, until, deadline } = previousPeriodOf(now);
    const reports = new Map<string, Promise<InvoicePeriodReportResponseDto>>();
    const reportOf = (stores: TaxpayerStore[]) => {
      const key = stores.map(({ id }) => id).join();
      const report =
        reports.get(key) ??
        this.invoicePeriodReport.getInvoicePeriodReport(stores, period);
      reports.set(key, report);

      return report;
    };

    let notified = 0;
    for (const { recipient, stores } of await this.listTaxpayers(
      period,
      until,
      now,
    )) {
      const [{ id: organizationId, currency, slug }] = stores;
      try {
        const report = await reportOf(stores);
        const mustFile = stores.some((store) =>
          isFilingRequired(store, platformDateString(since), until),
        );
        if (
          !mustFile &&
          !report.issued.count &&
          !report.allowances.count &&
          !report.anomalies.length
        )
          continue;

        await this.db.transaction(async (tx) => {
          const [claimed] = await tx
            .insert(invoiceFilingReminder)
            .values({
              id: randomUUID(),
              organizationId,
              period,
              userId: recipient.id,
            })
            .onConflictDoNothing()
            .returning({ id: invoiceFilingReminder.id });
          if (!claimed) return;

          await this.mails.sendInvoiceFilingReminder({
            closedInSystem:
              mustFile &&
              stores.every(({ closedAt }) => closedAt && closedAt < since),
            recipient: { email: recipient.email, lang: recipient.lang },
            organizationName: stores.map(({ name }) => name).join('、'),
            currency,
            path: `${REPORTS_PAGE}?${new URLSearchParams({ organization: slug, tab: 'invoices', period })}`,
            deadline,
            report,
          });
          notified += 1;
        });
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }

  /** 每位 owner 名下的門市依統編分組，一個統編寄一封；沒填統編的門市各自一封 */
  private async listTaxpayers(
    period: string,
    until: Date,
    now: Date,
  ): Promise<Taxpayer[]> {
    const [owned, reminded] = await Promise.all([
      this.db
        .select({
          recipient: { id: user.id, email: user.email, lang: user.lang },
          store: {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            currency: organization.currency,
            closedAt: organization.closedAt,
            taxId: organizationInvoiceSetting.taxId,
            taxSuspendedFrom: organizationInvoiceSetting.taxSuspendedFrom,
            taxResumedOn: organizationInvoiceSetting.taxResumedOn,
            taxDeregisteredOn: organizationInvoiceSetting.taxDeregisteredOn,
          },
        })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .leftJoin(
          organizationInvoiceSetting,
          eq(organizationInvoiceSetting.organizationId, organization.id),
        )
        .where(
          and(
            eq(member.role, 'owner'),
            notBanned(now),
            lt(organization.createdAt, utcTimestampParam(until)),
          ),
        )
        .orderBy(asc(organization.createdAt), asc(organization.id)),
      this.db
        .select({
          organizationId: invoiceFilingReminder.organizationId,
          userId: invoiceFilingReminder.userId,
        })
        .from(invoiceFilingReminder)
        .where(eq(invoiceFilingReminder.period, period)),
    ]);

    const taxpayers = new Map<string, Taxpayer>();
    for (const { recipient, store } of owned) {
      const key = `${recipient.id}:${store.taxId ?? store.id}`;
      const taxpayer = taxpayers.get(key);
      if (taxpayer) taxpayer.stores.push(store);
      else taxpayers.set(key, { recipient, stores: [store] });
    }
    const sent = new Set(
      reminded.map(
        ({ organizationId, userId }) => `${userId}:${organizationId}`,
      ),
    );

    return [...taxpayers.values()].filter(
      ({ recipient, stores }) =>
        !stores.some(({ id }) => sent.has(`${recipient.id}:${id}`)),
    );
  }
}
