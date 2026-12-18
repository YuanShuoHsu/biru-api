import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  platformTime,
  toCsv,
  type CsvColumn,
} from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import type { AttendanceShiftExportQueryDto } from './dto/attendance-shift-pagination-query.dto.js';

const ATTENDANCE_FLAGS = [
  'late',
  'early',
  'absent',
  'missingClockOut',
] as const;

@Injectable()
export class AttendanceShiftCsvService {
  constructor(
    private readonly attendanceShiftsService: AttendanceShiftsService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async shifts(
    actor: AttendanceActor,
    query: AttendanceShiftExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceShiftsService.exportShifts(actor, query);
    const lang = toLanguage(I18nContext.current()?.lang);
    const t = (key: CsvColumn) =>
      this.i18n.t(`common.reports.csv.${key}`, { lang });

    return toCsv([
      [
        t('employee'),
        t('email'),
        t('team'),
        t('dayKind'),
        t('shiftStartsAt'),
        t('shiftEndsAt'),
        t('clockInAt'),
        t('clockOutAt'),
        t('status'),
        t('attendanceFlags'),
        t('workedHours'),
        t('breakMinutes'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        row.teamName,
        this.i18n.t(`common.reports.dayKinds.${row.dayKind}`, { lang }),
        platformTime(row.startsAt),
        platformTime(row.endsAt),
        platformTime(row.clockInAt),
        platformTime(row.clockOutAt),
        this.i18n.t(`common.reports.shiftStates.${row.state}`, { lang }),
        ATTENDANCE_FLAGS.filter((flag) => row[flag])
          .map((flag) =>
            this.i18n.t(`common.reports.attendanceFlags.${flag}`, { lang }),
          )
          .join(' / '),
        Math.round((row.workedSeconds / 3600) * 100) / 100,
        Math.round((row.breakSeconds / 60) * 10) / 10,
      ]),
    ]);
  }
}
