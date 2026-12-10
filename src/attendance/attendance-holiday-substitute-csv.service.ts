import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { platformDateString } from '../common/constants/timezone.js';
import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { toCsv, type CsvColumn } from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import type { AttendanceHolidaySubstituteExportQueryDto } from './dto/attendance-holiday-substitute.dto.js';

@Injectable()
export class AttendanceHolidaySubstituteCsvService {
  constructor(
    private readonly attendanceLeavesService: AttendanceLeavesService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async holidaySubstitutes(
    actor: AttendanceActor,
    query: AttendanceHolidaySubstituteExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceLeavesService.exportHolidaySubstitutes(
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
        t('holidayDate'),
        t('holidayName'),
        t('substituteDate'),
        t('status'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        row.holidayDate,
        row.holidayName,
        row.substituteStartsAt && platformDateString(row.substituteStartsAt),
        this.i18n.t(
          `common.reports.holidaySubstituteStatuses.${
            !row.owed ? 'notOwed' : row.substituteId ? 'designated' : 'pending'
          }`,
          { lang },
        ),
      ]),
    ]);
  }
}
