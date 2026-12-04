import { Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';

import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { WaitlistService } from '../waitlist/waitlist.service.js';

import { TasksService } from './tasks.service.js';

describe('TasksService.handleOfferDailyLimitResetCron', () => {
  const resetDailyLimits = vi.fn<MenuStockService['resetDailyLimits']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(undefined, undefined, undefined, undefined, undefined, undefined, {
    resetDailyLimits,
  });

  beforeEach(() => {
    resetDailyLimits.mockReset();
  });

  it('每小時執行，讓每間門市在自己的換日點之後恢復', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleOfferDailyLimitResetCron',
        )?.value as object,
      ),
    ).toMatchObject({ cronTime: CronExpression.EVERY_HOUR });
  });

  it('恢復所有門市的每日限量', async () => {
    resetDailyLimits.mockResolvedValue(2);

    await service.handleOfferDailyLimitResetCron();

    expect(resetDailyLimits).toHaveBeenCalledWith();
  });

  it('失敗時記錄錯誤而不拋出', async () => {
    const error = new Error('db down');
    resetDailyLimits.mockRejectedValue(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(service.handleOfferDailyLimitResetCron()).resolves.toBe(
      undefined,
    );
    expect(logged).toHaveBeenCalledWith('恢復每日限量失敗', error);
    logged.mockRestore();
  });
});

describe('TasksService.handleWaitlistOverdueCron', () => {
  const emitNewlyOverdue = vi.fn<WaitlistService['emitNewlyOverdue']>();
  const createService = () =>
    new (TasksService as unknown as new (...args: unknown[]) => TasksService)(
      ...Array<undefined>(13),
      { emitNewlyOverdue },
    );

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    emitNewlyOverdue.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('推送失敗時不前移檢查時間，下一分鐘從同一個起點補推', async () => {
    const service = createService();
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    emitNewlyOverdue.mockRejectedValueOnce(new Error('db down'));
    vi.setSystemTime(new Date('2026-12-04T10:01:00Z'));
    await service.handleWaitlistOverdueCron();

    emitNewlyOverdue.mockResolvedValue(undefined);
    vi.setSystemTime(new Date('2026-12-04T10:02:00Z'));
    await service.handleWaitlistOverdueCron();

    expect(emitNewlyOverdue.mock.calls.map(([since]) => since)).toEqual([
      new Date('2026-12-04T10:00:00Z'),
      new Date('2026-12-04T10:00:00Z'),
    ]);
    logged.mockRestore();
  });

  it('推送成功後，下一次從這次檢查的時間起算', async () => {
    const service = createService();
    emitNewlyOverdue.mockResolvedValue(undefined);
    vi.setSystemTime(new Date('2026-12-04T10:01:00Z'));
    await service.handleWaitlistOverdueCron();

    vi.setSystemTime(new Date('2026-12-04T10:02:00Z'));
    await service.handleWaitlistOverdueCron();

    expect(emitNewlyOverdue.mock.calls[1][0]).toEqual(
      new Date('2026-12-04T10:01:00Z'),
    );
  });
});
