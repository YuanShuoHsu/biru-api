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
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import type { AttendanceLeaveCaseExportQueryDto } from './dto/attendance-leave-case-pagination-query.dto.js';

const MINUTES_PER_DAY = 24 * 60;

const roundAmount = (value: number) => Math.round(value * 100) / 100;

@Injectable()
export class AttendanceLeaveCaseCsvService {
  constructor(
    private readonly attendanceLeavesService: AttendanceLeavesService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async leaveCases(
    actor: AttendanceActor,
    query: AttendanceLeaveCaseExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceLeavesService.exportLeaveCases(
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
        t('leaveType'),
        t('caseReference'),
        t('eventDate'),
        t('leaveStartsAt'),
        t('leaveEndsAt'),
        t('granted'),
        t('used'),
        t('unit'),
        t('paidPercent'),
        t('reason'),
      ],
      ...rows.map((row) => {
        const minutesPerUnit = row.calendarLeave ? MINUTES_PER_DAY : 60;
        return [
          row.employeeName,
          row.employeeEmail,
          row.leaveTypeStatutoryKind === 'custom'
            ? row.leaveTypeName
            : this.i18n.t(
                `common.reports.statutoryLeaveKinds.${row.leaveTypeStatutoryKind}`,
                { lang },
              ),
          row.reference,
          platformDateString(row.eventDate),
          platformTime(row.startsAt),
          platformTime(row.endsAt),
          roundAmount(row.grantedMinutes / minutesPerUnit),
          roundAmount(row.usedMinutes / minutesPerUnit),
          this.i18n.t(
            `common.reports.leaveDurationUnits.${row.calendarLeave ? 'days' : 'hours'}`,
            { lang },
          ),
          row.paidPercent,
          row.reason,
        ];
      }),
    ]);
  }
}
