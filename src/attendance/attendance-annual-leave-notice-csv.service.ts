import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  dollars,
  platformTime,
  toCsv,
  type CsvColumn,
} from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import type { AttendanceAnnualLeaveNoticeExportQueryDto } from './dto/attendance-annual-leave-notice-pagination-query.dto.js';

@Injectable()
export class AttendanceAnnualLeaveNoticeCsvService {
  constructor(
    private readonly attendanceLeavesService: AttendanceLeavesService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async annualLeaveNotices(
    actor: AttendanceActor,
    query: AttendanceAnnualLeaveNoticeExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceLeavesService.exportAnnualLeaveNotices(
      actor,
      query,
    );
    const lang = toLanguage(I18nContext.current()?.lang);
    const t = (key: CsvColumn) =>
      this.i18n.t(`common.reports.csv.${key}`, { lang });
    const minutes = this.i18n.t('common.reports.leaveDurationUnits.minutes', {
      lang,
    });

    return toCsv([
      [
        t('employee'),
        t('email'),
        t('periodStartsAt'),
        t('periodEndsAt'),
        t('notifiedAt'),
        t('granted'),
        t('carriedIn'),
        t('used'),
        t('leaveDates'),
        t('unused'),
        t('unit'),
        t('settlement'),
        t('unusedLeavePay'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        platformTime(row.periodStart),
        platformTime(row.periodEnd),
        platformTime(row.notifiedAt),
        row.grantedMinutes,
        row.carriedInMinutes,
        row.usedMinutes,
        row.leaves
          .map(
            ({ endsAt, startsAt }) =>
              `${platformTime(startsAt)}–${platformTime(endsAt)}`,
          )
          .join(' / '),
        row.unusedMinutes,
        minutes,
        this.i18n.t(`common.reports.annualLeaveSettlements.${row.settlement}`, {
          lang,
        }),
        row.payouts.length
          ? dollars(
              row.payouts
                .reduce((sum, payout) => sum + BigInt(payout.amountCents), 0n)
                .toString(),
            )
          : null,
      ]),
    ]);
  }
}
