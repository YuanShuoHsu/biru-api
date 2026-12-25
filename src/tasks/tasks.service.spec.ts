import { Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';

import type { ChecklistRemindersService } from '../checklists/checklist-reminders.service.js';
import { CRON_ENABLED } from '../common/constants/cron.js';
import type { ImageOrphansService } from '../images/image-orphans.service.js';
import type { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import type { MenuStockService } from '../inventory/menu-stock.service.js';
import type { MemberTierNotificationsService } from '../member-tiers/member-tier-notifications.service.js';
import type { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import type { OrderNotificationsService } from '../orders/order-notifications.service.js';
import type { PayrollRulesService } from '../payroll/payroll-rules.service.js';
import type { StaffNotificationsService } from '../push/staff-notifications.service.js';
import type { InvoiceReconciliationService } from '../reports/invoice-reconciliation.service.js';
import type { NameModerationService } from '../users/name-moderation.service.js';
import type { WaitlistService } from '../waitlist/waitlist.service.js';

import { TasksService } from './tasks.service.js';

describe('TasksService.handleOfferDailyLimitResetCron', () => {
  const resetDailyLimits = vi.fn<MenuStockService['resetDailyLimits']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(9), { resetDailyLimits });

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

describe('TasksService.handleInvoiceFilingReminderCron', () => {
  it('單數月 1 日到申報期限 15 日，台灣時間每天 9 點執行', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleInvoiceFilingReminderCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: '0 9 1-15 1,3,5,7,9,11 *',
      timeZone: 'Asia/Taipei',
    });
  });
});

describe('TasksService.handleExpiredLotsCron', () => {
  const wasteExpiredLots =
    vi.fn<InventoryTransactionsService['wasteExpiredLots']>();
  const refresh = vi.fn<MenuStockService['refresh']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(7), { wasteExpiredLots }, undefined, { refresh });

  beforeEach(() => {
    wasteExpiredLots.mockReset();
    refresh.mockReset();
  });

  it('台灣時間每天午夜執行', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleExpiredLotsCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_DAY_AT_MIDNIGHT,
      timeZone: 'Asia/Taipei',
    });
  });

  it('報廢到期批次後更新那些門市的售完狀態', async () => {
    wasteExpiredLots.mockResolvedValue(['a', 'b']);

    await service.handleExpiredLotsCron();

    expect(refresh.mock.calls).toEqual([['a'], ['b']]);
  });
});

describe('TasksService 會員等級通知', () => {
  const expireDue = vi.fn<MemberTiersService['expireDue']>();
  const notifyPending =
    vi.fn<MemberTierNotificationsService['notifyPending']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(8), { expireDue }, ...Array<undefined>(12), {
    notifyPending,
  });

  it.each([
    ['handleMemberTierChangesCron', CronExpression.EVERY_HOUR],
    ['handleMemberTierRetentionReminderCron', CronExpression.EVERY_DAY_AT_10AM],
  ])('%s 只在 CRON_ENABLED 時執行', (handler, cronTime) => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(TasksService.prototype, handler)
          ?.value as object,
      ),
    ).toMatchObject({ cronTime, disabled: !CRON_ENABLED });
  });

  it('到期評定失敗時仍寄出尚未通知的變更', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    expireDue.mockRejectedValue(new Error('db down'));
    notifyPending.mockResolvedValue(0);

    await service.handleMemberTierExpiryCron();

    expect(notifyPending).toHaveBeenCalledWith();
    logged.mockRestore();
  });
});

describe('TasksService.handleWaitlistOverdueCron', () => {
  const emitNewlyOverdue = vi.fn<WaitlistService['emitNewlyOverdue']>();
  const createService = () =>
    new (TasksService as unknown as new (...args: unknown[]) => TasksService)(
      ...Array<undefined>(17),
      { emitNewlyOverdue },
    );

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    emitNewlyOverdue.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('只推送本行程的連線，所以不受 CRON_ENABLED 控制', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleWaitlistOverdueCron',
        )?.value as object,
      ),
    ).not.toHaveProperty('disabled');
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

describe('TasksService.handlePlatformDailyDigestCron', () => {
  const sweep = vi.fn<ImageOrphansService['sweep']>();
  const notifyPlatformDailyDigest =
    vi.fn<OrderNotificationsService['notifyPlatformDailyDigest']>();
  const dataIssues = vi.fn<PayrollRulesService['dataIssues']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(
    ...Array<undefined>(5),
    { sweep },
    ...Array<undefined>(4),
    { notifyPlatformDailyDigest },
    undefined,
    { dataIssues },
  );

  beforeEach(() => {
    sweep.mockReset().mockResolvedValue({ applied: true, kinds: [] });
    dataIssues.mockReset().mockResolvedValue([]);
    notifyPlatformDailyDigest.mockReset().mockResolvedValue(1);
  });

  it('台灣時間每天 8 點執行', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handlePlatformDailyDigestCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_DAY_AT_8AM,
      timeZone: 'Asia/Taipei',
    });
  });

  it('實際刪除孤兒圖片，並把刪除的總數列進全平台每日總覽', async () => {
    sweep.mockResolvedValue({
      applied: true,
      kinds: [
        { kind: 'banner', scanned: 3, count: 2, keys: ['banner/a.png'] },
        { kind: 'user', scanned: 1, count: 1, keys: ['user/b.png'] },
      ],
    });

    await service.handlePlatformDailyDigestCron();

    expect(sweep).toHaveBeenCalledWith(true);
    expect(notifyPlatformDailyDigest).toHaveBeenCalledWith(
      expect.any(Date),
      3,
      [],
    );
  });

  it('清除失敗時記錄錯誤，總覽照常寄出', async () => {
    const error = new Error('s3 down');
    sweep.mockRejectedValue(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await service.handlePlatformDailyDigestCron();

    expect(logged).toHaveBeenCalledWith('清除孤兒圖片失敗', error);
    expect(notifyPlatformDailyDigest).toHaveBeenCalledWith(
      expect.any(Date),
      0,
      [],
    );
    logged.mockRestore();
  });

  it('把薪資官方資料的問題列進總覽', async () => {
    dataIssues.mockResolvedValue([{ kind: 'rulesUnchecked' }]);

    await service.handlePlatformDailyDigestCron();

    expect(notifyPlatformDailyDigest).toHaveBeenCalledWith(
      expect.any(Date),
      0,
      [{ kind: 'rulesUnchecked' }],
    );
  });

  it('檢查薪資官方資料失敗時記錄錯誤，總覽照常寄出', async () => {
    const error = new Error('db down');
    dataIssues.mockRejectedValue(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await service.handlePlatformDailyDigestCron();

    expect(logged).toHaveBeenCalledWith('檢查薪資官方資料失敗', error);
    expect(notifyPlatformDailyDigest).toHaveBeenCalledWith(
      expect.any(Date),
      0,
      [],
    );
    logged.mockRestore();
  });
});

describe('TasksService.handleNameModerationCron', () => {
  const moderatePending = vi.fn<NameModerationService['moderatePending']>();
  const notifyRejectedNames =
    vi.fn<NameModerationService['notifyRejectedNames']>();
  const serviceWith = (enabled: boolean) =>
    new (TasksService as unknown as new (...args: unknown[]) => TasksService)(
      ...Array<undefined>(19),
      { enabled, moderatePending, notifyRejectedNames },
    );

  beforeEach(() => {
    moderatePending.mockReset();
    notifyRejectedNames.mockReset();
  });

  it('每小時執行，只在 cron 啟用的環境，上一輪未結束時略過', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleNameModerationCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_HOUR,
      disabled: !CRON_ENABLED,
      waitForCompletion: true,
    });
  });

  it('沒有金鑰時不補審，仍寄出被拒名稱的通知', async () => {
    await serviceWith(false).handleNameModerationCron();

    expect(moderatePending).not.toHaveBeenCalled();
    expect(notifyRejectedNames).toHaveBeenCalledTimes(1);
  });

  it('補審待審的名稱與暱稱，失敗時記錄錯誤而不拋出', async () => {
    moderatePending.mockResolvedValueOnce(3);
    await serviceWith(true).handleNameModerationCron();
    expect(moderatePending).toHaveBeenCalledTimes(1);

    const error = new Error('db down');
    moderatePending.mockRejectedValueOnce(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await expect(serviceWith(true).handleNameModerationCron()).resolves.toBe(
      undefined,
    );
    expect(logged).toHaveBeenCalledWith('審核名稱與暱稱失敗', error);
    expect(notifyRejectedNames).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it('寄送通知失敗時記錄錯誤而不拋出', async () => {
    const error = new Error('db down');
    notifyRejectedNames.mockRejectedValueOnce(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(serviceWith(true).handleNameModerationCron()).resolves.toBe(
      undefined,
    );
    expect(logged).toHaveBeenCalledWith('寄送名稱未通過審核通知失敗', error);
    logged.mockRestore();
  });
});

describe('TasksService.handleStaffAlertsCron', () => {
  const notifyUnattendedOrders =
    vi.fn<StaffNotificationsService['notifyUnattendedOrders']>();
  const notifyOfflinePrinters =
    vi.fn<StaffNotificationsService['notifyOfflinePrinters']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(20), { notifyOfflinePrinters, notifyUnattendedOrders });

  it('每分鐘執行，且寫入共用資料庫所以受 CRON_ENABLED 控制', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleStaffAlertsCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_MINUTE,
      disabled: !CRON_ENABLED,
    });
  });

  it('沒人看單的檢查失敗時仍檢查印表機，且不拋出', async () => {
    const error = new Error('db down');
    notifyUnattendedOrders.mockRejectedValue(error);
    notifyOfflinePrinters.mockResolvedValue(0);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(service.handleStaffAlertsCron()).resolves.toBe(undefined);
    expect(notifyOfflinePrinters).toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith('推播沒人看的新訂單失敗', error);
    logged.mockRestore();
  });
});

describe('TasksService.handleChecklistRemindersCron', () => {
  const checkStores = vi.fn<ChecklistRemindersService['checkStores']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(22), { checkStores });

  it('每 10 分鐘執行，且寫入共用資料庫所以受 CRON_ENABLED 控制', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        Object.getOwnPropertyDescriptor(
          TasksService.prototype,
          'handleChecklistRemindersCron',
        )?.value as object,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_10_MINUTES,
      disabled: !CRON_ENABLED,
    });
  });

  it('檢查失敗時記錄錯誤且不拋出', async () => {
    const error = new Error('db down');
    checkStores.mockRejectedValue(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(service.handleChecklistRemindersCron()).resolves.toBe(
      undefined,
    );
    expect(logged).toHaveBeenCalledWith('檢查未填完的檢查表失敗', error);
    logged.mockRestore();
  });
});

describe('TasksService.handleInvoiceReconciliationCron', () => {
  const reconcile = vi.fn<InvoiceReconciliationService['reconcile']>();
  const service = new (
    TasksService as unknown as new (...args: unknown[]) => TasksService
  )(...Array<undefined>(23), { reconcile });

  it('失敗時記錄錯誤而不拋出', async () => {
    const error = new Error('db down');
    reconcile.mockRejectedValue(error);
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await service.handleInvoiceReconciliationCron();

    expect(logged).toHaveBeenCalledWith('和綠界核對發票失敗', error);
    logged.mockRestore();
  });
});
