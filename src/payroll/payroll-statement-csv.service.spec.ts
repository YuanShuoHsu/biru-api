import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { PayrollStatementCsvService } from './payroll-statement-csv.service.js';
import type { PayrollService } from './payroll.service.js';

const translations = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as unknown;

const i18n = {
  t: (key: string, { lang }: { lang: string }) =>
    key
      .split('.')
      .slice(1)
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)[part],
        translations(lang),
      ),
} as unknown as I18nService<I18nTranslations>;

describe('PayrollStatementCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and statuses and writes amounts in dollars', async () => {
    const payrollService = {
      exportStatements: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          month: '2026-01',
          paidOn: '2026-02-05',
          status: 'published',
          grossCents: '3000050',
          deductionCents: '500025',
          netCents: '2500025',
        },
        {
          employeeName: 'Ben',
          employeeEmail: 'ben@example.com',
          month: '2026-01',
          paidOn: null,
          status: 'draft',
          grossCents: '2800000',
          deductionCents: '400000',
          netCents: '2400000',
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new PayrollStatementCsvService(
      i18n,
      payrollService as unknown as PayrollService,
    );
    const query = { filterField: 'status', filterOperator: 'is' } as const;

    const csv = await service.statements(actor, query);

    expect(payrollService.exportStatements).toHaveBeenCalledWith(actor, query);
    expect(csv).toBe(
      '﻿員工,電子信箱,月份,發薪日,狀態,應發薪資,應扣金額,實發薪資\r\n' +
        'Amy,amy@example.com,2026-01,2026-02-05,已發布,30000.5,5000.25,25000.25\r\n' +
        'Ben,ben@example.com,2026-01,,草稿,28000,4000,24000\r\n',
    );
  });
});
