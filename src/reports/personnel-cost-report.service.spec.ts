import { I18nContext } from 'nestjs-i18n';

import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PersonnelCostReportPageQueryDto } from './dto/personnel-cost-report.dto.js';
import { PersonnelCostReportService } from './personnel-cost-report.service.js';

const statement = (jobTitle: string | null) => ({
  employeeId: jobTitle ?? 'none',
  jobTitle,
  snapshot: { grossCents: '100', employerPensionCents: '6' },
});

describe('PersonnelCostReportService', () => {
  const service = new PersonnelCostReportService({} as DrizzleDB);
  const jobTitles = async (query: Partial<PersonnelCostReportPageQueryDto>) =>
    (
      await service.getPersonnelCostReport('org', {
        month: '2026-10',
        ...query,
      })
    ).rows.map(({ jobTitle }) => jobTitle);

  beforeEach(() => {
    vi.spyOn(
      service as unknown as { monthOf: () => Promise<unknown> },
      'monthOf',
    ).mockResolvedValue({
      statements: [statement('店長'), statement(null)],
      employees: [],
    });
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string) =>
        key === 'common.reports.csv.noJobTitle' ? '未設定職位' : key,
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('沒填職位的列可用畫面上的「未設定職位」搜尋', async () => {
    await expect(jobTitles({ quickFilterValue: '未設定' })).resolves.toEqual([
      null,
    ]);
    await expect(jobTitles({ quickFilterValue: '店長' })).resolves.toEqual([
      '店長',
    ]);
  });

  it('「為空」篩選仍以沒填職位判斷', async () => {
    await expect(
      jobTitles({
        filterField: 'jobTitle',
        filterOperator: 'isEmpty',
      }),
    ).resolves.toEqual([null]);
  });
});
