import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, eq, gte, isNull, lt, notExists, or, sql } from 'drizzle-orm';

import {
  DAY_MS,
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import { invoiceFilingReminder } from '../db/schema/invoices.js';
import { member, organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import { InvoicePeriodReportService } from './invoice-period-report.service.js';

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
    const stores = await this.db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        currency: organization.currency,
        openInPeriod: sql<boolean>`${or(
          isNull(organization.closedAt),
          gte(organization.closedAt, utcTimestampParam(since)),
        )}`,
      })
      .from(organization)
      .where(lt(organization.createdAt, utcTimestampParam(until)))
      .orderBy(asc(organization.id));

    let notified = 0;
    for (const store of stores) {
      try {
        const recipients = await this.db
          .select({ id: user.id, email: user.email, lang: user.lang })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(
            and(
              eq(member.organizationId, store.id),
              eq(member.role, 'owner'),
              notBanned(now),
              notExists(
                this.db
                  .select({ id: invoiceFilingReminder.id })
                  .from(invoiceFilingReminder)
                  .where(
                    and(
                      eq(invoiceFilingReminder.organizationId, store.id),
                      eq(invoiceFilingReminder.period, period),
                      eq(invoiceFilingReminder.userId, user.id),
                    ),
                  ),
              ),
            ),
          );
        if (!recipients.length) continue;

        const report = await this.invoicePeriodReport.getInvoicePeriodReport(
          store.id,
          period,
        );
        if (
          !store.openInPeriod &&
          !report.issued.count &&
          !report.allowances.count &&
          !report.anomalies.length
        )
          continue;

        for (const { id: userId, ...recipient } of recipients) {
          try {
            await this.db.transaction(async (tx) => {
              const [claimed] = await tx
                .insert(invoiceFilingReminder)
                .values({
                  id: randomUUID(),
                  organizationId: store.id,
                  period,
                  userId,
                })
                .onConflictDoNothing()
                .returning({ id: invoiceFilingReminder.id });
              if (!claimed) return;

              await this.mails.sendInvoiceFilingReminder({
                recipient,
                organizationName: store.name,
                currency: store.currency,
                path: `${REPORTS_PAGE}?${new URLSearchParams({ organization: store.slug, tab: 'invoices', period })}`,
                deadline,
                report,
              });
              notified += 1;
            });
          } catch (error) {
            this.logger.error(error);
          }
        }
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }
}
