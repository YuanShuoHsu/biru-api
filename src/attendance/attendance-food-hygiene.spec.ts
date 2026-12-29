import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { randomUUID } from 'node:crypto';

import { createPGlite } from '../../test/pglite.js';
import {
  DAY_MS,
  platformDateString,
  platformMidnight,
} from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';
import { TasksService } from '../tasks/tasks.service.js';

import { AttendanceEmployeesService } from './attendance-employees.service.js';
import { AttendanceFoodHygieneController } from './attendance-food-hygiene.controller.js';
import { AttendanceFoodHygieneService } from './attendance-food-hygiene.service.js';
import { AttendanceNotificationsService } from './attendance-notifications.service.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { anniversary } from './leave-rules.js';

const owner = { organizationId: 'store', userId: 'owner', role: 'owner' };
const training = {
  minutes: 180,
  course: '食品安全衛生',
  provider: '桃園市政府衛生局',
};
const today = new Date(platformMidnight(Date.now()));
const day = (offset: number, from = today) =>
  platformDateString(new Date(from.getTime() + offset * DAY_MS));
const monthsAgo = (months: number) => anniversary(today, -months);

describe('AttendanceFoodHygieneController', () => {
  it('讀取要有員工讀取權限，登記、更正與作廢要有員工更新權限', () => {
    const actionOf = (method: keyof AttendanceFoodHygieneController) =>
      (
        Reflect.getMetadata(
          ROLES_KEY,
          AttendanceFoodHygieneController.prototype[method],
        ) as { action: unknown }
      ).action;

    for (const method of ['healthChecks', 'hygieneTrainings'] as const)
      expect(actionOf(method)).toEqual({ employee: ['read'] });
    for (const method of [
      'createHealthCheck',
      'updateHealthCheck',
      'voidHealthCheck',
      'createHygieneTraining',
      'updateHygieneTraining',
      'voidHygieneTraining',
    ] as const)
      expect(actionOf(method)).toEqual({ employee: ['update'] });
  });
});

describe('Food hygiene records', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: AttendanceFoodHygieneService;
  let employees: AttendanceEmployeesService;
  const sendFoodHygieneDigest = vi.fn();

  const hire = async (
    id: string,
    hiredAt: Date,
    terminatedAt: Date | null = null,
    organizationId = 'store',
  ) => {
    await db
      .insert(schema.user)
      .values({ id, name: id, firstName: id, email: `${id}@example.com` });
    await db.insert(schema.member).values({
      id: `member-${id}`,
      organizationId,
      userId: id,
      createdAt: hiredAt,
    });
    await db
      .insert(schema.attendanceEmployee)
      .values({ id, organizationId, userId: id, hiredAt, terminatedAt });
  };
  const train = (
    employeeId: string,
    category: 'newHire' | 'annual',
    trainedOn: string,
    minutes = 180,
  ) =>
    service.createHygieneTraining(owner, employeeId, {
      ...training,
      category,
      trainedOn,
      minutes,
    });
  const travelTo = (time: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${time}+08:00`));
  };
  const memberRow = async (name: string) => {
    const { data } = await employees.members(owner, { limit: 100 });
    return data.find((row) => row.name === name)!;
  };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceFoodHygieneService(db as unknown as DrizzleDB);
    employees = new AttendanceEmployeesService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(async () => {
    sendFoodHygieneDigest.mockReset().mockResolvedValue(undefined);
    await client.exec(
      'truncate deleted_record, attendance_health_check, attendance_hygiene_training, attendance_audit, attendance_employee, organization, "user" cascade',
    );
    await db.insert(schema.organization).values(
      ['store', 'other'].map((id) => ({
        id,
        name: id,
        slug: id,
        createdAt: new Date(),
        addressCountry: 'TW',
        addressLocality: '大園區',
        addressRegion: '桃園市',
        streetAddress: '中正東路一段',
      })),
    );
    await db.insert(schema.user).values({
      id: 'owner',
      name: 'owner',
      firstName: 'owner',
      email: 'owner@example.com',
    });
    await db.insert(schema.member).values({
      id: 'member-owner',
      organizationId: 'store',
      userId: 'owner',
      role: 'owner',
      createdAt: new Date(),
    });
  });

  it('登記、更正與作廢健康檢查，各留一筆稽核；作廢後同一天可以重新登記', async () => {
    await hire('amy', monthsAgo(1));
    const created = await service.createHealthCheck(owner, 'amy', {
      checkedOn: day(-40),
    });
    expect(created).not.toHaveProperty('organizationId');

    await expect(
      service.createHealthCheck(owner, 'amy', { checkedOn: day(-40) }),
    ).rejects.toMatchObject({ response: { code: 'healthCheckExists' } });
    await expect(
      service.createHealthCheck(owner, 'amy', { checkedOn: day(1) }),
    ).rejects.toMatchObject({ response: { code: 'futureRecordDate' } });

    await service.updateHealthCheck(owner, created.id, { checkedOn: day(-39) });
    await service.voidHealthCheck(owner, created.id);
    await expect(
      service.updateHealthCheck(owner, created.id, { checkedOn: day(-38) }),
    ).rejects.toMatchObject({ response: { code: 'notFound' } });
    await service.createHealthCheck(owner, 'amy', { checkedOn: day(-39) });

    expect(await service.healthChecks(owner, 'amy')).toHaveLength(2);
    const audits = await db.query.attendanceAudit.findMany({
      orderBy: schema.attendanceAudit.createdAt,
    });
    expect(audits.map(({ action }) => action)).toEqual([
      'healthCheck.create',
      'healthCheck.update',
      'healthCheck.void',
      'healthCheck.create',
    ]);
    expect(audits[0].changes).toEqual({
      employeeId: 'amy',
      checkedOn: { redacted: true },
    });
    expect(audits[1].changes).toEqual({
      before: { checkedOn: { redacted: true } },
      after: { checkedOn: { redacted: true } },
    });
  });

  it('碰不到別間門市的員工與紀錄', async () => {
    await hire('amy', monthsAgo(1));
    const check = await service.createHealthCheck(owner, 'amy', {
      checkedOn: day(-1),
    });
    const lesson = await train('amy', 'newHire', day(-1));
    const other = { ...owner, organizationId: 'other' };
    const missing = { response: { code: 'notFound' } };

    await expect(service.healthChecks(other, 'amy')).rejects.toMatchObject(
      missing,
    );
    await expect(service.hygieneTrainings(other, 'amy')).rejects.toMatchObject(
      missing,
    );
    await expect(
      service.createHealthCheck(other, 'amy', { checkedOn: day(-2) }),
    ).rejects.toMatchObject(missing);
    await expect(
      service.voidHealthCheck(other, check.id),
    ).rejects.toMatchObject(missing);
    await expect(
      service.voidHygieneTraining(other, lesson.id),
    ).rejects.toMatchObject(missing);
  });

  it('有紀錄的員工不能刪除', async () => {
    await hire('amy', monthsAgo(1));
    expect(await memberRow('amy')).toMatchObject({ deletable: true });
    await service.createHealthCheck(owner, 'amy', { checkedOn: day(-1) });

    expect(await memberRow('amy')).toMatchObject({ deletable: false });
    await expect(employees.deleteEmployee(owner, 'amy')).rejects.toMatchObject({
      response: { code: 'employeeInUse' },
    });
  });

  it('健康檢查以曆年計算：隔年 12 月 31 日前都有效，最後 30 天為 expiring，沒有紀錄為 invalid', async () => {
    travelTo('2027-01-01T00:00:00');
    const hiredAt = new Date('2025-01-01T00:00:00+08:00');
    for (const id of ['none', 'before', 'january', 'december'])
      await hire(id, hiredAt);
    await hire('left', hiredAt, new Date('2026-12-01T00:00:00+08:00'));
    for (const [id, checkedOn] of [
      ['before', '2025-12-31'],
      ['january', '2026-01-01'],
      ['december', '2026-12-31'],
      ['left', '2026-01-01'],
    ])
      await service.createHealthCheck(owner, id, { checkedOn });

    const statusesAt = async (time: string) => {
      travelTo(time);
      const { data } = await employees.members(owner, { limit: 100 });
      return Object.fromEntries(
        data.map((row) => [row.name, row.healthCheckStatus]),
      );
    };
    const statuses = {
      none: 'invalid',
      before: 'invalid',
      january: 'valid',
      december: 'valid',
      left: null,
      owner: null,
    };
    const expiring = {
      ...statuses,
      january: 'expiring',
      december: 'expiring',
    };

    expect(await statusesAt('2027-01-01T00:00:00')).toEqual(statuses);
    expect(await memberRow('january')).toMatchObject({
      healthCheckExpiresOn: '2027-12-31',
    });
    expect(await statusesAt('2027-11-30T23:59:00')).toEqual(statuses);
    expect(await statusesAt('2027-12-01T00:00:00')).toEqual(expiring);
    expect(await statusesAt('2027-12-31T23:59:00')).toEqual(expiring);

    await service.createHealthCheck(owner, 'january', {
      checkedOn: '2027-12-31',
    });
    expect(await statusesAt('2028-01-01T00:00:00')).toEqual({
      ...statuses,
      december: 'invalid',
    });
  });

  it('作廢的健康檢查不計入狀態', async () => {
    await hire('amy', monthsAgo(1));
    const { id } = await service.createHealthCheck(owner, 'amy', {
      checkedOn: day(-1),
    });
    await service.voidHealthCheck(owner, id);

    expect(await memberRow('amy')).toMatchObject({
      healthCheckStatus: 'invalid',
      healthCheckExpiresOn: null,
    });
  });

  it('教育訓練：新進累計未滿 3 小時為 invalid，在職時數不抵新進時數', async () => {
    await hire('amy', monthsAgo(1));
    await train('amy', 'newHire', day(-20), 90);
    await train('amy', 'annual', day(-10));
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'invalid',
    });

    await train('amy', 'newHire', day(-5), 90);
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
      hygieneTrainingMissedYears: [],
    });
  });

  it('教育訓練：到職當年只看新進時數，隔年起每個曆年要滿 3 小時，最後 30 天未滿為 expiring', async () => {
    travelTo('2026-12-31T12:00:00');
    await hire('amy', new Date('2026-03-01T00:00:00+08:00'));
    await train('amy', 'newHire', '2026-03-10');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
    });

    travelTo('2027-11-30T23:59:00');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
    });
    travelTo('2027-12-01T00:00:00');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'expiring',
    });

    await train('amy', 'annual', '2027-12-01');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
      hygieneTrainingMissedYears: [],
    });
  });

  it('教育訓練：隔年才上完的新進時數，也算上課那一年的時數', async () => {
    travelTo('2027-01-10T12:00:00');
    await hire('amy', new Date('2026-12-28T00:00:00+08:00'));
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'invalid',
    });

    await train('amy', 'newHire', '2027-01-10');
    travelTo('2028-01-01T00:00:00');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
      hygieneTrainingMissedYears: [],
    });
  });

  it('教育訓練：上一年度未滿為 invalid，補滿目前年度後恢復，但過去的缺漏仍列出', async () => {
    travelTo('2027-02-01T12:00:00');
    await hire('amy', new Date('2024-06-01T00:00:00+08:00'));
    await train('amy', 'newHire', '2024-06-01');
    await train('amy', 'annual', '2025-01-01', 90);
    await train('amy', 'annual', '2025-12-31', 90);
    await train('amy', 'annual', '2026-06-01', 60);
    const missed = [{ from: '2026-01-01', to: '2026-12-31', minutes: 60 }];
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'invalid',
      hygieneTrainingMissedYears: missed,
    });

    await train('amy', 'annual', '2027-02-01');
    expect(await memberRow('amy')).toMatchObject({
      hygieneTrainingStatus: 'valid',
      hygieneTrainingMissedYears: missed,
    });
    expect(await service.hygieneTrainings(owner, 'amy')).toMatchObject({
      data: { length: 5 },
      missedYears: missed,
    });
  });

  it('還沒到職的人沒有合格紀錄就是 invalid，離職後不列出未結束的年度', async () => {
    travelTo('2027-06-01T12:00:00');
    await hire('soon', new Date('2027-06-08T00:00:00+08:00'));
    await hire(
      'left',
      new Date('2025-06-01T00:00:00+08:00'),
      new Date('2027-03-01T00:00:00+08:00'),
    );

    expect(await memberRow('soon')).toMatchObject({
      healthCheckStatus: 'invalid',
      hygieneTrainingStatus: 'invalid',
      hygieneTrainingMissedYears: [],
    });
    expect(await memberRow('left')).toMatchObject({
      hygieneTrainingStatus: null,
      hygieneTrainingMissedYears: [
        { from: '2026-01-01', to: '2026-12-31', minutes: 0 },
      ],
    });
  });

  it('可依狀態篩選與排序，待辦數字計入需要處理的在職員工', async () => {
    await hire('amy', monthsAgo(1));
    await hire('ben', monthsAgo(1));
    await hire('left', monthsAgo(12), new Date(today.getTime() - DAY_MS));
    await service.createHealthCheck(owner, 'amy', { checkedOn: day(-1) });
    await train('amy', 'newHire', day(-1));

    const { data } = await employees.employees(owner, {
      filterField: 'healthCheckStatus',
      filterOperator: 'is',
      filterValue: 'invalid',
    });
    expect(data).toEqual([
      expect.objectContaining({
        name: 'ben',
        healthCheckStatus: 'invalid',
        healthCheckExpiresOn: null,
        hygieneTrainingStatus: 'invalid',
      }),
    ]);
    const sorted = await employees.members(owner, {
      sortBy: 'hygieneTrainingStatus',
      sortDirection: 'asc',
    });
    expect(sorted.data.slice(0, 2).map(({ name }) => name)).toEqual([
      'ben',
      'amy',
    ]);

    const requests = new AttendanceRequestsService(
      ...([db] as unknown as ConstructorParameters<
        typeof AttendanceRequestsService
      >),
    );
    Object.assign(requests, {
      shifts: { unreviewedOvertimeShiftIds: () => [] },
      leaves: { unresolvedHolidaySubstitutes: () => 0 },
    });
    await hire('removed', monthsAgo(1));
    await db.delete(schema.member).where(eq(schema.member.userId, 'removed'));
    expect(await requests.reviewCounts(owner)).toMatchObject({
      healthChecks: 1,
      hygieneTrainings: 1,
    });
  });

  it('每日摘要只寄給能讀取員工資料的成員，附上過去未滿的年度', async () => {
    travelTo('2027-06-01T12:00:00');
    const hiredAt = new Date('2027-05-01T00:00:00+08:00');
    await hire('amy', new Date('2025-06-01T00:00:00+08:00'));
    await hire('fine', hiredAt);
    await service.createHealthCheck(owner, 'fine', { checkedOn: '2027-05-01' });
    await train('fine', 'newHire', '2027-05-01');
    await hire('elsewhere', hiredAt, null, 'other');
    await hire('removed', hiredAt);
    await db.delete(schema.member).where(eq(schema.member.userId, 'removed'));

    const notifications = new AttendanceNotificationsService(
      ...([
        db,
        { sendFoodHygieneDigest } as unknown as MailsService,
      ] as unknown as ConstructorParameters<
        typeof AttendanceNotificationsService
      >),
    );
    expect(await notifications.notifyFoodHygieneDigest()).toBe(1);

    const amy = { name: 'amy', email: 'amy@example.com' };
    expect(sendFoodHygieneDigest).toHaveBeenCalledWith({
      recipient: expect.objectContaining({ email: 'owner@example.com' }),
      organizationName: 'store',
      path: '/attendance/settings/employees?organization=store',
      count: 1,
      healthCheckInvalid: [amy],
      healthCheckExpiring: [],
      hygieneTrainingInvalid: [amy],
      hygieneTrainingExpiring: [],
      missedYears: [
        { ...amy, from: '2026-01-01', to: '2026-12-31', minutes: 0 },
      ],
    });
  });

  it('建檔滿五年的健康檢查自動清除，不留存到 deleted_record', async () => {
    await hire('amy', monthsAgo(72));
    await db.insert(schema.attendanceHealthCheck).values(
      [
        ['old', new Date(monthsAgo(60).getTime() - DAY_MS)],
        ['kept', new Date(monthsAgo(60).getTime() + 2 * DAY_MS)],
      ].map(([id, createdAt]) => ({
        id: id as string,
        organizationId: 'store',
        employeeId: 'amy',
        checkedOn: platformDateString(createdAt as Date),
        createdAt: createdAt as Date,
      })),
    );
    const tasks = new (
      TasksService as unknown as new (db: unknown) => TasksService
    )(db);

    await tasks.handleHealthCheckRetentionCron();

    expect(await service.healthChecks(owner, 'amy')).toEqual([
      expect.objectContaining({ id: 'kept' }),
    ]);
    expect(await db.query.deletedRecord.findMany()).toEqual([]);
  });

  it('資料庫拒絕不是 30 分鐘倍數的時數', async () => {
    await hire('amy', monthsAgo(1));
    await expect(
      db.insert(schema.attendanceHygieneTraining).values({
        ...training,
        id: randomUUID(),
        organizationId: 'store',
        employeeId: 'amy',
        trainedOn: day(-1),
        category: 'newHire',
        minutes: 45,
      }),
    ).rejects.toThrow();
  });
});
