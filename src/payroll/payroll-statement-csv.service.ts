import { Injectable } from '@nestjs/common';

import { I18nContext, I18nService } from 'nestjs-i18n';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import { toLanguage } from '../common/utils/language.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { toCsv, type CsvColumn } from '../reports/report-csv.service.js';

import type { PayrollStatementExportQueryDto } from './dto/payroll-statement-pagination-query.dto.js';
import { PayrollService } from './payroll.service.js';

const dollars = (cents: string) => Number(cents) / 100;

@Injectable()
export class PayrollStatementCsvService {
  constructor(
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly payrollService: PayrollService,
  ) {}

  async statements(
    actor: AttendanceActor,
    query: PayrollStatementExportQueryDto,
  ): Promise<string> {
    const rows = await this.payrollService.exportStatements(actor, query);
    const lang = toLanguage(I18nContext.current()?.lang);
    const t = (key: CsvColumn) =>
      this.i18n.t(`common.reports.csv.${key}`, { lang });

    return toCsv([
      [
        t('employee'),
        t('email'),
        t('month'),
        t('paidOn'),
        t('status'),
        t('gross'),
        t('deduction'),
        t('netPay'),
      ],
      ...rows.map((row) => [
        row.employeeName,
        row.employeeEmail,
        row.month,
        row.paidOn,
        this.i18n.t(`common.reports.payslipStatuses.${row.status}`, { lang }),
        dollars(row.grossCents),
        dollars(row.deductionCents),
        dollars(row.netCents),
      ]),
    ]);
  }
}
