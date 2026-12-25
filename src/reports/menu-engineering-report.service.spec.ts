import {
  type BreakEvenReportService,
  type CostedItem,
  pricedAtSale,
} from './break-even-report.service.js';
import { MenuEngineeringReportService } from './menu-engineering-report.service.js';

const item = (
  menuItemId: string,
  quantity: number,
  grossProfit: number | null,
): CostedItem => ({
  menuItemId,
  name: menuItemId,
  quantity,
  revenue: 1000,
  cost: grossProfit === null ? null : 1000 - grossProfit,
  grossCost: grossProfit === null ? null : 1000 - grossProfit,
  grossProfit,
  grossMarginRate: grossProfit === null ? null : grossProfit / 1000,
});

describe('MenuEngineeringReportService', () => {
  const breakEven = { itemsOf: vi.fn() };
  const service = new MenuEngineeringReportService(
    breakEven as unknown as BreakEvenReportService,
  );
  const range = {
    since: '2026-11-01T00:00:00+08:00',
    until: '2026-12-01T00:00:00+08:00',
  };

  const classifiable = [
    item('americano', 100, 1000),
    item('affogato', 10, 500),
    item('latte', 40, 800),
    item('scone', 5, 50),
  ];

  beforeEach(() => vi.clearAllMocks());

  it('以份數加權的每份毛利（不是各品項的簡單平均 22.5）與 70% 平均銷量把品項分成四類', async () => {
    breakEven.itemsOf.mockResolvedValue(classifiable);

    const report = await service.getMenuEngineeringReport('org', range);

    expect(breakEven.itemsOf).toHaveBeenCalledWith(
      'org',
      new Date(range.since),
      new Date(range.until),
      pricedAtSale,
    );
    expect(report.marginThreshold).toBe(15.16);
    expect(report.popularityThreshold).toBe(27.13);
    expect(
      Object.fromEntries(
        report.rows.map(({ menuItemId, unitGrossProfit, category }) => [
          menuItemId,
          { unitGrossProfit, category },
        ]),
      ),
    ).toEqual({
      americano: { unitGrossProfit: 10, category: 'plowhorse' },
      affogato: { unitGrossProfit: 50, category: 'puzzle' },
      latte: { unitGrossProfit: 20, category: 'star' },
      scone: { unitGrossProfit: 10, category: 'dog' },
    });
    expect(report.counts).toEqual({
      star: 1,
      plowhorse: 1,
      puzzle: 1,
      dog: 1,
      unpriced: 0,
    });
    expect(report.points).toEqual([
      {
        menuItemId: 'americano',
        name: 'americano',
        quantity: 100,
        unitGrossProfit: 10,
        category: 'plowhorse',
      },
      {
        menuItemId: 'affogato',
        name: 'affogato',
        quantity: 10,
        unitGrossProfit: 50,
        category: 'puzzle',
      },
      {
        menuItemId: 'latte',
        name: 'latte',
        quantity: 40,
        unitGrossProfit: 20,
        category: 'star',
      },
      {
        menuItemId: 'scone',
        name: 'scone',
        quantity: 5,
        unitGrossProfit: 10,
        category: 'dog',
      },
    ]);
    expect(report.rows[0]).not.toHaveProperty('grossCost');
    expect(report).toMatchObject({
      since: range.since,
      until: range.until,
      total: 4,
    });
  });

  it('成本未設定與淨份數 ≤ 0 的品項不分類，也不影響門檻', async () => {
    breakEven.itemsOf.mockResolvedValue([
      ...classifiable,
      item('cake', 20, null),
      item('tea', 0, null),
      item('mocha', 0, -30),
      item('refunded', -2, -100),
    ]);

    const report = await service.getMenuEngineeringReport('org', range);

    expect(report.marginThreshold).toBe(15.16);
    expect(report.popularityThreshold).toBe(27.13);
    expect(
      report.rows
        .filter(({ category }) => category === null)
        .map(({ menuItemId, unitGrossProfit }) => [
          menuItemId,
          unitGrossProfit,
        ]),
    ).toEqual([
      ['cake', null],
      ['tea', null],
      ['mocha', null],
      ['refunded', null],
    ]);
    expect(report.points).toHaveLength(4);
    expect(report.counts.unpriced).toBe(1);
    expect(report.total).toBe(8);
  });

  it('沒有可分類的品項時門檻為 null', async () => {
    breakEven.itemsOf.mockResolvedValue([
      item('cake', 20, null),
      item('mocha', 0, -30),
    ]);

    const report = await service.getMenuEngineeringReport('org', range);

    expect(report).toMatchObject({
      marginThreshold: null,
      popularityThreshold: null,
      counts: { star: 0, plowhorse: 0, puzzle: 0, dog: 0, unpriced: 1 },
      points: [],
    });
    expect(report.rows.map(({ category }) => category)).toEqual([null, null]);
  });

  it('依分類篩選、依每份毛利排序並分頁，散佈圖仍含所有可分類品項', async () => {
    breakEven.itemsOf.mockResolvedValue([
      ...classifiable,
      item('cake', 20, null),
    ]);

    const report = await service.getMenuEngineeringReport('org', {
      ...range,
      filterField: 'category',
      filterOperator: 'isAnyOf',
      filterValue: 'star,puzzle,dog',
      sortBy: 'unitGrossProfit',
      sortDirection: 'desc',
      limit: 2,
    });

    expect(report.rows.map(({ menuItemId }) => menuItemId)).toEqual([
      'affogato',
      'latte',
    ]);
    expect(report.total).toBe(3);
    expect(report.points).toHaveLength(4);
  });

  it('結束時間不晚於起始時間時拒絕', async () => {
    await expect(
      service.getMenuEngineeringReport('org', {
        since: range.until,
        until: range.since,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'rangeInvalid' },
    });
    expect(breakEven.itemsOf).not.toHaveBeenCalled();
  });

  it('區間超過 366 天時拒絕', async () => {
    await expect(
      service.getMenuEngineeringReport('org', {
        since: '2025-01-01T00:00:00+08:00',
        until: '2026-01-03T00:00:00+08:00',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'rangeTooLong' },
    });
  });
});
