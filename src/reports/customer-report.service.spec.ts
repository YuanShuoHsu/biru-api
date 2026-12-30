import type { LeaderboardsService } from '../leaderboards/leaderboards.service.js';

import { CustomerReportService } from './customer-report.service.js';

const row = (userId: string, spendingRank: number, visits: number) => ({
  userId,
  name: userId,
  email: `${userId}@example.com`,
  spending: 1000 - spendingRank,
  spendingRank,
  visits,
  visitsRank: 4 - visits,
});

describe('CustomerReportService', () => {
  const customerRanking = vi.fn();
  const service = new CustomerReportService({
    customerRanking,
    spendingCurrencyOf: () => Promise.resolve('TWD'),
  } as unknown as LeaderboardsService);

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-11-30T16:30:00Z'),
      toFake: ['Date'],
    });
    customerRanking.mockResolvedValue([
      row('amy', 1, 1),
      row('bob', 2, 3),
      row('cara', 3, 2),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('省略 period 時取台北當月，不分頁時依消費金額名次回傳全部', async () => {
    await expect(service.getCustomerReport('org', {})).resolves.toMatchObject({
      currency: 'TWD',
      period: '2026-12',
      total: 3,
      rows: [{ userId: 'amy' }, { userId: 'bob' }, { userId: 'cara' }],
    });
    expect(customerRanking).toHaveBeenCalledWith('org', '2026-12');
  });

  it('依欄位排序、篩選與分頁', async () => {
    await expect(
      service.getCustomerReport(undefined, {
        period: 'all',
        sortBy: 'visits',
        sortDirection: 'desc',
        limit: 1,
        offset: 1,
      }),
    ).resolves.toMatchObject({ total: 3, rows: [{ userId: 'cara' }] });
    expect(customerRanking).toHaveBeenCalledWith(null, 'all');

    await expect(
      service.getCustomerReport('org', {
        filterField: 'email',
        filterOperator: 'startsWith',
        filterValue: 'b',
      }),
    ).resolves.toMatchObject({ total: 1, rows: [{ userId: 'bob' }] });
  });
});
