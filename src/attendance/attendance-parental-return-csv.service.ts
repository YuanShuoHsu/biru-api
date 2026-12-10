import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { platformDateString } from '../common/constants/timezone.js';
import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  platformTime,
  toCsv,
  type CsvColumn,
} from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceParentalService } from './attendance-parental.service.js';
import type { AttendanceParentalReturnExportQueryDto } from './dto/attendance-parental-return-pagination-query.dto.js';

@Injectable()
export class AttendanceParentalReturnCsvService {
  constructor(
    private readonly attendanceParentalService: AttendanceParentalService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async parentalReturns(
    actor: AttendanceActor,
    query: AttendanceParentalReturnExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceParentalService.exportParentalReturns(
      actor,
      query,
    );
    const lang = toLanguage(I18nContext.current()?.lang);
    const t = (key: CsvColumn) =>
      this.i18n.t(`common.reports.csv.${key}`, { lang });

    return toCsv([
      [
        t('employee'),
        t('email'),
        t('returnsAt'),
        t('originalLeaveStartsAt'),
        t('originalLeaveEndsAt'),
        t('reason'),
        t('status'),
        t('reviewReason'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        platformDateString(row.returnsAt),
        platformTime(row.originalStartsAt),
        platformTime(row.originalEndsAt),
        row.reason,
        this.i18n.t(`common.reports.parentalReturnStatuses.${row.status}`, {
          lang,
        }),
        row.reviewReason,
      ]),
    ]);
  }
}
