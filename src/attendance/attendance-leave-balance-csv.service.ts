import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  csvTranslator,
  platformTime,
  toCsv,
} from '../reports/report-csv.service.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import type { AttendanceLeaveBalanceExportQueryDto } from './dto/attendance-leave-balance-pagination-query.dto.js';

@Injectable()
export class AttendanceLeaveBalanceCsvService {
  constructor(
    private readonly attendanceLeavesService: AttendanceLeavesService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  async leaveBalances(
    actor: AttendanceActor,
    query: AttendanceLeaveBalanceExportQueryDto,
  ): Promise<string> {
    const rows = await this.attendanceLeavesService.exportLeaveBalances(
      actor,
      query,
    );
    const { lang, t } = csvTranslator(this.i18n);
    const minutes = this.i18n.t('common.reports.leaveDurationUnits.minutes', {
      lang,
    });

    return toCsv([
      [
        t('employee'),
        t('email'),
        t('leaveType'),
        t('year'),
        t('periodStartsAt'),
        t('periodEndsAt'),
        t('granted'),
        t('used'),
        t('remaining'),
        t('unit'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        row.leaveTypeStatutoryKind === 'custom'
          ? row.leaveTypeName
          : this.i18n.t(
              `common.reports.statutoryLeaveKinds.${row.leaveTypeStatutoryKind}`,
              { lang },
            ),
        row.year,
        platformTime(row.startsAt),
        platformTime(row.endsAt),
        row.grantedMinutes,
        row.usedMinutes,
        row.remainingMinutes,
        minutes,
      ]),
    ]);
  }
}
