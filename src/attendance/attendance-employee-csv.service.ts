import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { platformDateString } from '../common/constants/timezone.js';
import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { toCsv, type CsvColumn } from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceEmployeesService } from './attendance-employees.service.js';
import type { AttendanceEmployeeExportQueryDto } from './dto/attendance-employee-pagination-query.dto.js';

@Injectable()
export class AttendanceEmployeeCsvService {
  constructor(
    private readonly attendanceEmployeesService: AttendanceEmployeesService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async members(
    actor: AttendanceActor,
    query: AttendanceEmployeeExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceEmployeesService.exportMembers(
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
        t('jobTitle'),
        t('hiredAt'),
        t('terminatedAt'),
        t('employmentType'),
        t('status'),
      ],
      ...rows.map((row) => [
        row.name,
        row.email,
        row.jobTitle,
        row.hiredAt && platformDateString(row.hiredAt),
        row.terminatedAt && platformDateString(row.terminatedAt),
        row.employmentType &&
          this.i18n.t(`common.reports.employmentTypes.${row.employmentType}`, {
            lang,
          }),
        this.i18n.t(`common.reports.employeeStatuses.${row.status}`, {
          lang,
        }),
      ]),
    ]);
  }
}
