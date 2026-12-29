import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, eq, gte, lt } from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import { findStoreMembers } from '../common/utils/users.js';
import { member } from '../db/schema/organizations.js';
import { order } from '../db/schema/orders.js';
import {
  staffMealLimitReminder,
  staffMealSignature,
} from '../db/schema/staff-meals.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';

import {
  MONTHLY_STAFF_MEAL_LIMIT,
  StaffMealReportService,
} from './staff-meal-report.service.js';

const REPORTS_PAGE = '/reports';

// 月底最後一天才超過的，以及寄信失敗的，月初還要補寄
const PREVIOUS_MONTH_GRACE_DAYS = 7;

const monthOf = (date: Date) => platformDateString(date).slice(0, 7);

@Injectable()
export class StaffMealNotificationsService {
  private readonly logger = new Logger(StaffMealNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly staffMealReport: StaffMealReportService,
  ) {}

  async notifyLimitExceeded(now = new Date()): Promise<number> {
    const months = new Set([
      monthOf(new Date(now.getTime() - PREVIOUS_MONTH_GRACE_DAYS * DAY_MS)),
      monthOf(now),
    ]);

    let notified = 0;
    for (const month of months) notified += await this.notifyMonth(month, now);

    return notified;
  }

  private async notifyMonth(month: string, now: Date): Promise<number> {
    const { start, end } = payrollPeriod(month);
    const stores = await this.db
      .selectDistinct({ id: order.sellerId })
      .from(staffMealSignature)
      .innerJoin(order, eq(order.id, staffMealSignature.orderId))
      .where(
        and(
          gte(staffMealSignature.signedAt, start),
          lt(staffMealSignature.signedAt, end),
        ),
      );

    let notified = 0;
    for (const { id: organizationId } of stores) {
      try {
        const { rows } = await this.staffMealReport.getStaffMealReport(
          organizationId,
          { month },
        );
        const exceeded = rows.filter(({ nonDeductible }) => nonDeductible > 0);
        if (!exceeded.length) continue;

        const owners = await findStoreMembers(
          this.db,
          [organizationId],
          now,
          eq(member.role, 'owner'),
        );
        for (const owner of owners) {
          try {
            if (await this.notifyOwner(owner, month, exceeded)) notified += 1;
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

  private notifyOwner(
    {
      currency,
      storeName,
      storeSlug,
      userId,
      ...recipient
    }: Awaited<ReturnType<typeof findStoreMembers>>[number],
    month: string,
    exceeded: {
      cost: number;
      employeeId: string;
      employeeName: string;
      nonDeductible: number;
    }[],
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const claimed = await tx
        .insert(staffMealLimitReminder)
        .values(
          exceeded.map(({ employeeId }) => ({
            id: randomUUID(),
            employeeId,
            month,
            userId,
          })),
        )
        .onConflictDoNothing()
        .returning({ employeeId: staffMealLimitReminder.employeeId });
      if (!claimed.length) return false;

      const claimedIds = new Set(claimed.map(({ employeeId }) => employeeId));
      await this.mails.sendStaffMealLimitReminder({
        recipient,
        organizationName: storeName,
        currency,
        path: `${REPORTS_PAGE}?${new URLSearchParams({ organization: storeSlug, tab: 'staffMeals', month })}`,
        month: payrollPeriod(month).start,
        limit: MONTHLY_STAFF_MEAL_LIMIT,
        employees: exceeded
          .filter(({ employeeId }) => claimedIds.has(employeeId))
          .map(({ cost, employeeName, nonDeductible }) => ({
            cost,
            name: employeeName,
            nonDeductible,
          })),
      });

      return true;
    });
  }
}
