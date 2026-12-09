import { DAY_MS } from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';

import {
  median,
  sameWeekdayWindows,
  suggestBatches,
} from './batch-suggestions.js';

const dayNumberOf = (date: string) => Date.parse(date) / DAY_MS;

const samplesOf = (usages: number[]) =>
  usages.map((usage, index) => ({ start: index * DAY_MS, usage }));

const base = {
  openToday: true,
  samples: samplesOf([100, 100, 100, 100]),
  createdAt: 0,
  usedToday: 0,
  inventoryLevel: 0,
  expiredQuantity: 0,
  yieldQuantity: 50,
};

describe('sameWeekdayWindows', () => {
  it('取過去 8 週同星期幾的營業日區間，略過公休日', () => {
    const calendar = openingCalendar('Mo-Sa 08:00-18:00', [
      {
        openingHours: null,
        validFrom: '2026-11-18',
        validThrough: '2026-11-18',
      },
    ]);
    const today = dayNumberOf('2026-12-02');

    const windows = sameWeekdayWindows(calendar, today);

    expect(windows).toHaveLength(7);
    expect(windows[0]).toEqual({
      start: calendar.businessDayStart(today - 7),
      end: calendar.businessDayStart(today - 6),
    });
    expect(windows.map(({ start }) => start)).not.toContain(
      calendar.businessDayStart(dayNumberOf('2026-11-18')),
    );
  });
});

describe('median', () => {
  it('奇數取中間值', () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  it('偶數取中間兩個的平均', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('沒有值時為 null', () => {
    expect(median([])).toBeNull();
  });
});

describe('suggestBatches', () => {
  it('今天公休時建議 0 批', () => {
    expect(suggestBatches({ ...base, openToday: false })).toEqual({
      typicalUsage: 100,
      sampleDays: 4,
      suggestedBatches: 0,
      reason: 'closed',
    });
  });

  it('採用日少於 4 天時資料不足', () => {
    expect(
      suggestBatches({ ...base, samples: samplesOf([100, 100, 100]) }),
    ).toEqual({
      typicalUsage: null,
      sampleDays: 3,
      suggestedBatches: null,
      reason: 'insufficientData',
    });
  });

  it('早於食材建立時間的日子不採用', () => {
    expect(
      suggestBatches({
        ...base,
        samples: samplesOf([100, 100, 100, 100, 100]),
        createdAt: 2 * DAY_MS,
      }),
    ).toMatchObject({ sampleDays: 3, reason: 'insufficientData' });
  });

  it('沒有產量時無法建議', () => {
    expect(suggestBatches({ ...base, yieldQuantity: null })).toMatchObject({
      typicalUsage: 100,
      suggestedBatches: null,
      reason: 'yieldMissing',
    });
  });

  it('以中位數扣掉今天已用量與庫存後無條件進位', () => {
    expect(
      suggestBatches({
        ...base,
        samples: samplesOf([80, 120, 200, 140, 10]),
        usedToday: 20,
        inventoryLevel: 30,
      }),
    ).toEqual({
      typicalUsage: 120,
      sampleDays: 5,
      suggestedBatches: 2,
      reason: null,
    });
  });

  it('偶數個採用日以中間兩個的平均計算', () => {
    expect(
      suggestBatches({ ...base, samples: samplesOf([60, 100, 140, 300]) }),
    ).toMatchObject({ typicalUsage: 120, suggestedBatches: 3 });
  });

  it('庫存扣掉已過期還沒報廢的量', () => {
    expect(
      suggestBatches({ ...base, inventoryLevel: 80, expiredQuantity: 30 }),
    ).toMatchObject({ suggestedBatches: 1, reason: null });
  });

  it('已用量與庫存足夠時建議 0 批', () => {
    expect(
      suggestBatches({ ...base, usedToday: 60, inventoryLevel: 70 }),
    ).toMatchObject({ suggestedBatches: 0, reason: null });
  });

  it('剩餘需求剛好是整數批時容忍浮點誤差', () => {
    expect(
      suggestBatches({
        ...base,
        samples: samplesOf([1.1, 1.1, 1.1, 1.1]),
        yieldQuantity: 0.1,
      }),
    ).toMatchObject({ suggestedBatches: 11 });
  });
});
