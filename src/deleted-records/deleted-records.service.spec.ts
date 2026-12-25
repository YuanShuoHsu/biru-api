import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq, inArray, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { v4 as uuidv4 } from 'uuid';

import { createPGlite } from '../../test/pglite.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { MenusService } from '../menus/menus.service.js';
import * as schema from '../db/schema/index.js';
import { banner } from '../db/schema/banners.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { DeletedRecordsService } from './deleted-records.service.js';

describe('DeletedRecordsService.restore', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: DeletedRecordsService;
  const storeDataUrl = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      { storeDataUrl } as never,
      {} as never,
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    storeDataUrl.mockReset();
  });

  it('還原時把留存的 data URL 圖片轉存到儲存空間', async () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const stored = 'https://images.example.com/banner/abc.png';
    storeDataUrl.mockResolvedValue(stored);
    await db.insert(banner).values([
      { id: 'b-data', image: dataUrl },
      { id: 'b-url', image: 'https://images.example.com/banner/old.png' },
      { id: 'b-invalid', image: 'data:image/png;base64,***' },
    ]);
    await db.delete(banner);
    const batchIds = (
      await db
        .selectDistinct({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
    ).map(({ batchId }) => batchId);

    await service.restore(batchIds, {
      id: 'admin',
      name: 'admin',
      email: 'admin@example.com',
    });

    expect(storeDataUrl).toHaveBeenCalledTimes(1);
    expect(storeDataUrl).toHaveBeenCalledWith('banner', dataUrl);
    expect(
      await db
        .select({ id: banner.id, image: banner.image })
        .from(banner)
        .orderBy(banner.id),
    ).toEqual([
      { id: 'b-data', image: stored },
      { id: 'b-invalid', image: 'data:image/png;base64,***' },
      { id: 'b-url', image: 'https://images.example.com/banner/old.png' },
    ]);
    const [audit] = await db
      .select({ changes: schema.auditLog.changes })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.resourceId, 'b-data'));
    expect(JSON.stringify(audit.changes)).toContain(stored);
    expect(JSON.stringify(audit.changes)).not.toContain(dataUrl);
    await db.delete(banner);
    await db.delete(deletedRecord);
  });

  it('還原寫入的異動紀錄，時間與一般異動紀錄一樣是帶 Z 的 UTC', async () => {
    const startsAt = new Date('2026-12-24T16:00:00.000Z');
    await db.insert(banner).values({ id: 'b-time', image: 'banner', startsAt });
    await db.delete(banner);
    const [{ batchId }] = await db.select().from(deletedRecord);

    await service.restore([batchId], {
      id: 'admin',
      name: 'admin',
      email: 'admin@example.com',
    });

    const [audit] = await db
      .select({ changes: schema.auditLog.changes })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.resourceId, 'b-time'));
    expect(audit.changes.startsAt).toEqual({
      before: null,
      after: startsAt.toISOString(),
    });
    expect(await db.select({ startsAt: banner.startsAt }).from(banner)).toEqual(
      [{ startsAt }],
    );
    await db.delete(banner);
    await db.delete(deletedRecord);
  });

  it('還原 commit 後才失敗的異動紀錄不會讓請求失敗', async () => {
    await db.insert(banner).values({ id: 'b1', image: 'banner' });
    await db.delete(banner);
    const [{ batchId }] = await db.select().from(deletedRecord);
    vi.spyOn(
      service as unknown as { resolveOrganizationId: () => Promise<never> },
      'resolveOrganizationId',
    ).mockRejectedValue(new Error('lookup failed'));

    await expect(
      service.restore([batchId], {
        id: 'admin',
        name: 'admin',
        email: 'admin@example.com',
      }),
    ).resolves.toBeUndefined();
    expect(await db.select({ id: banner.id }).from(banner)).toEqual([
      { id: 'b1' },
    ]);
  });

  it('不符合目前必填規則的門市無法還原，回 409 而不是 500', async () => {
    await db.insert(deletedRecord).values({
      batchId: 99,
      tableName: 'organization',
      recordId: 'old',
      data: {
        id: 'old',
        name: '舊門市',
        slug: 'old',
        created_at: '2026-01-01T00:00:00',
      },
    });

    await expect(
      service.restore([99], {
        id: 'admin',
        name: 'admin',
        email: 'admin@example.com',
      }),
    ).rejects.toMatchObject({
      response: { code: 'restoreInvalid', error: 'Conflict' },
      status: 409,
    });
  });
  it('平台管理員經由服務還原時以 owner 身分操作', async () => {
    const createShiftType = vi.fn();
    const serviceRestored = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      { createShiftType } as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
    await db.insert(deletedRecord).values({
      batchId: 100,
      tableName: 'attendance_shift_type',
      recordId: 'st1',
      data: {
        id: 'st1',
        organization_id: 'org1',
        name: '早班',
        start_time: '08:00',
        end_time: '16:00',
      },
    });

    await serviceRestored.restore([100], {
      id: 'admin',
      name: 'admin',
      email: 'admin@example.com',
    });

    expect(createShiftType).toHaveBeenCalledWith(
      { organizationId: 'org1', userId: 'admin', role: 'owner' },
      expect.anything(),
      expect.anything(),
    );
  });

  it('刪除員工時連帶刪除可上班時段與班次草稿，還原員工時一併寫回', async () => {
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org-avail', 'Biru', 'biru-avail', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values
        ('barista', 'Barista', 'Barista', 'barista@example.com');
      insert into attendance_employee (id, organization_id, user_id, hired_at) values
        ('emp-avail', 'org-avail', 'barista', '2026-01-01');
      insert into attendance_availability (id, organization_id, employee_id, weekday, start_time, end_time) values
        ('slot-1', 'org-avail', 'emp-avail', 1, '09:00', '17:00');
      insert into attendance_availability_exception (id, organization_id, employee_id, date) values
        ('exception-1', 'org-avail', 'emp-avail', '2027-01-04');
      insert into attendance_shift_draft (id, organization_id, employee_id, starts_at, ends_at) values
        ('draft-1', 'org-avail', 'emp-avail', '2027-01-05T09:00:00+08:00', '2027-01-05T17:00:00+08:00');
    `);
    await db
      .delete(schema.attendanceEmployee)
      .where(eq(schema.attendanceEmployee.id, 'emp-avail'));
    expect(await db.select().from(schema.attendanceAvailability)).toEqual([]);
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, 'emp-avail'));

    const saveEmployee = vi.fn(
      async (
        _actor: unknown,
        _dto: unknown,
        restored: {
          id: string;
          tx: DrizzleDB;
          finalize: (tx: unknown) => Promise<void>;
        },
      ) =>
        restored.tx.transaction(async (tx) => {
          await tx.execute(
            sql`insert into attendance_employee (id, organization_id, user_id, hired_at) values (${restored.id}, 'org-avail', 'barista', '2026-01-01')`,
          );
          await restored.finalize(tx);
        }),
    );
    const serviceRestored = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      { saveEmployee } as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );

    await serviceRestored.restore([batchId], {
      id: 'admin',
      name: 'admin',
      email: 'admin@example.com',
    });

    expect(
      await db
        .select({
          id: schema.attendanceAvailability.id,
          weekday: schema.attendanceAvailability.weekday,
        })
        .from(schema.attendanceAvailability),
    ).toEqual([{ id: 'slot-1', weekday: 1 }]);
    expect(
      await db
        .select({ id: schema.attendanceAvailabilityException.id })
        .from(schema.attendanceAvailabilityException),
    ).toEqual([{ id: 'exception-1' }]);
    expect(
      await db
        .select({ id: schema.attendanceShiftDraft.id })
        .from(schema.attendanceShiftDraft),
    ).toEqual([{ id: 'draft-1' }]);
    expect(
      await db
        .select()
        .from(deletedRecord)
        .where(eq(deletedRecord.batchId, batchId)),
    ).toEqual([]);
  });
});

describe('DeletedRecordsService.list', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: DeletedRecordsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
    await db.insert(deletedRecord).values([
      {
        batchId: 1,
        tableName: 'menu_item',
        recordId: 'i1',
        data: { name: { 'zh-TW': '拿鐵', en: 'Latte' } },
        deletedAt: new Date('2026-10-01T02:00:00Z'),
      },
      {
        batchId: 2,
        tableName: 'supplier',
        recordId: 's1',
        data: { name: '北區豆商', organization_id: 'org1' },
        deletedAt: new Date('2026-10-01T17:00:00Z'),
      },
      {
        batchId: 3,
        tableName: 'supplier',
        recordId: 's2',
        data: { name: '南區豆商', organization_id: 'org2' },
        deletedAt: new Date('2026-10-03T02:00:00Z'),
      },
      {
        batchId: 4,
        tableName: 'organization',
        recordId: 'org3',
        data: { name: '信義門市', slug: 'xinyi' },
        deletedAt: new Date('2026-09-30T02:00:00Z'),
      },
    ]);
    await db.insert(schema.auditLog).values({
      id: 'audit-s1',
      actorName: '王小明',
      actorEmail: 'ming@example.com',
      organizationId: null,
      resource: 'supplier',
      resourceId: 's1',
      action: 'delete',
      changes: {},
      createdAt: new Date('2026-10-01T17:00:10Z'),
    });
    await db.execute(
      sql`insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org1', '北投門市', 'beitou', now(), 'TW', '桃園市', '大園區', '中正東路一段'), ('org2', '大安門市', 'daan', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.execute(
      sql`insert into "user" (id, name, first_name, email, created_at, updated_at) values ('u-hua', '林小華', '小華', 'hua@example.com', now(), now())`,
    );
    await db.insert(schema.attendanceAudit).values({
      id: 'attendance-audit-s1',
      organizationId: 'org1',
      actorId: 'u-hua',
      action: 'employee.delete',
      resourceId: 's1',
      changes: {},
      createdAt: new Date('2026-10-01T17:00:00Z'),
    });
    await db.insert(schema.attendanceAudit).values({
      id: 'attendance-audit-s2',
      organizationId: 'org2',
      actorId: 'u-hua',
      action: 'employee.delete',
      resourceId: 's2',
      changes: {},
      createdAt: new Date('2026-10-03T02:00:05Z'),
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const ids = (result: { data: { batchId: number }[] }) =>
    result.data.map(({ batchId }) => batchId);

  it('快速搜尋比對多語名稱', async () => {
    const result = await service.list({ quickFilterValue: '拿鐵' });

    expect(ids(result)).toEqual([1]);
    expect(result.total).toBe(1);
  });

  it('快速搜尋不比對多語名稱的語言代碼', async () => {
    const result = await service.list({ quickFilterValue: 'zh-TW' });

    expect(ids(result)).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('快速搜尋比對純文字名稱', async () => {
    const result = await service.list({ quickFilterValue: '北區' });

    expect(ids(result)).toEqual([2]);
  });

  it('優先由異動紀錄帶出刪除者的姓名與 email，快速搜尋可比對 email', async () => {
    const result = await service.list({ quickFilterValue: 'ming@example' });

    expect(result.data).toEqual([
      expect.objectContaining({
        batchId: 2,
        deletedBy: '王小明',
        deletedByEmail: 'ming@example.com',
      }),
    ]);
  });

  it('沒有異動紀錄時改由出勤異動紀錄帶出刪除者', async () => {
    const result = await service.list({ quickFilterValue: 'hua@example' });

    expect(result.data).toEqual([
      expect.objectContaining({
        batchId: 3,
        deletedBy: '林小華',
        deletedByEmail: 'hua@example.com',
      }),
    ]);
  });

  it('快速搜尋以台灣時間比對刪除時間', async () => {
    const result = await service.list({ quickFilterValue: '2026/10/02' });

    expect(ids(result)).toEqual([2]);
  });

  it('平台視角的快速搜尋比對門市名稱', async () => {
    const result = await service.list({ quickFilterValue: '大安' });

    expect(ids(result)).toEqual([3]);
    expect(result.total).toBe(1);
  });

  it('店家視角的快速搜尋不比對門市名稱', async () => {
    const scope = { organizationId: 'org1', role: 'owner', closed: false };

    expect(
      ids(await service.list({ quickFilterValue: '北區' }, scope)),
    ).toEqual([2]);
    expect(
      ids(await service.list({ quickFilterValue: '北投' }, scope)),
    ).toEqual([]);
  });

  it('依資料類型篩選並依刪除時間排序', async () => {
    const result = await service.list({
      filterField: 'tableName',
      filterOperator: 'is',
      filterValue: 'supplier',
      sortBy: 'deletedAt',
      sortDirection: 'asc',
    });

    expect(ids(result)).toEqual([2, 3]);
    expect(result.total).toBe(2);
  });

  it('依台北日期篩選刪除時間', async () => {
    const result = await service.list({
      filterField: 'deletedAt',
      filterOperator: 'is',
      filterValue: '2026-10-02',
    });

    expect(ids(result)).toEqual([2]);
  });

  it('依組織名稱篩選時涵蓋被刪除的門市本身', async () => {
    const result = await service.list({
      filterField: 'organizationName',
      filterOperator: 'contains',
      filterValue: '信義',
    });

    expect(result.data).toMatchObject([
      { batchId: 4, organizationName: '信義門市' },
    ]);
  });

  it('店家視角的篩選只在本店資料內生效', async () => {
    const result = await service.list(
      {
        filterField: 'tableName',
        filterOperator: 'is',
        filterValue: 'supplier',
      },
      { organizationId: 'org1', role: 'owner', closed: false },
    );

    expect(ids(result)).toEqual([2]);
    expect(result.total).toBe(1);
  });

  it('店家視角標出不能還原的原因', async () => {
    await db.insert(deletedRecord).values({
      batchId: 5,
      tableName: 'member',
      recordId: 'm1',
      data: { id: 'm1', organization_id: 'org1', user_id: 'u1', role: 'owner' },
      deletedAt: new Date('2026-10-04T02:00:00Z'),
    });
    const reasons = async (role: string, closed: boolean) =>
      Object.fromEntries(
        (
          await service.list({}, { organizationId: 'org1', role, closed })
        ).data.map(({ batchId, canRestore, restoreBlockedBy }) => [
          batchId,
          { canRestore, restoreBlockedBy },
        ]),
      );

    expect(await reasons('owner', false)).toEqual({
      2: { canRestore: true, restoreBlockedBy: null },
      5: { canRestore: true, restoreBlockedBy: null },
    });
    expect(await reasons('admin', false)).toMatchObject({
      2: { canRestore: true, restoreBlockedBy: null },
      5: { canRestore: false, restoreBlockedBy: 'ownerOnly' },
    });
    expect(await reasons('owner', true)).toMatchObject({
      2: { canRestore: false, restoreBlockedBy: 'closed' },
    });
  });

  it('店家視角還原被擋下時回 403 forbidden', async () => {
    await db.insert(deletedRecord).values({
      batchId: 5,
      tableName: 'member',
      recordId: 'm1',
      data: { id: 'm1', organization_id: 'org1', user_id: 'u1', role: 'owner' },
      deletedAt: new Date('2026-10-04T02:00:00Z'),
    });

    await expect(
      service.restore(
        [5],
        { id: 'admin', name: 'admin', email: 'admin@example.com' },
        { organizationId: 'org1', role: 'admin', closed: false },
      ),
    ).rejects.toMatchObject({ response: { code: 'forbidden' }, status: 403 });
  });

  it('超過 30 天保留期的批次不列出也不能還原，即使每日清除還沒執行', async () => {
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'));

    expect(
      ids(await service.list({ sortBy: 'deletedAt', sortDirection: 'asc' })),
    ).toEqual([3, 5]);
    await expect(
      service.restore([1], {
        id: 'admin',
        name: 'admin',
        email: 'admin@example.com',
      }),
    ).rejects.toMatchObject({
      response: { code: 'batchNotFound' },
      status: 404,
    });
  });

  it('平台視角一律可以還原', async () => {
    const result = await service.list({});

    expect(result.data.every(({ restoreBlockedBy }) => !restoreBlockedBy)).toBe(
      true,
    );
  });
});

describe('DeletedRecordsService 還原平台管理員身分加入的成員', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: DeletedRecordsService;

  const actor = { id: 'admin', name: 'admin', email: 'admin@example.com' };
  const ownerScope = { organizationId: 'store', role: 'owner', closed: false };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
    await db.insert(schema.user).values(
      (['revoked', 'stillAdmin', 'staff'] as const).map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        firstName: id,
        role: id === 'stillAdmin' ? ('admin' as const) : ('user' as const),
      })),
    );
    await db.insert(schema.organization).values({
      id: 'store',
      name: 'Biru',
      slug: 'biru',
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '中正區',
      addressRegion: '臺北市',
      postalCode: '100',
      streetAddress: '忠孝西路一段 1 號',
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const deleteMember = async (
    userId: string,
    role: 'owner' | 'member',
    joinedAsPlatformAdmin: boolean,
  ) => {
    const id = uuidv4();
    await db.insert(schema.member).values({
      id,
      organizationId: 'store',
      userId,
      role,
      joinedAsPlatformAdmin,
      createdAt: new Date(),
    });
    await db.delete(schema.member).where(eq(schema.member.id, id));
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, id));

    return batchId;
  };

  const restoredMember = (userId: string) =>
    db.query.member.findFirst({
      where: eq(schema.member.userId, userId),
      columns: { role: true, joinedAsPlatformAdmin: true },
    });

  const blockedBy = async (batchId: number, scope?: typeof ownerScope) =>
    (await service.list({}, scope)).data.find((row) => row.batchId === batchId);

  it('店家擁有者不能還原已撤銷平台管理員的擁有者成員', async () => {
    const batchId = await deleteMember('revoked', 'owner', true);

    expect(await blockedBy(batchId, ownerScope)).toMatchObject({
      canRestore: false,
      restoreBlockedBy: 'revokedPlatformAdmin',
    });
    await expect(
      service.restore([batchId], actor, ownerScope),
    ).rejects.toMatchObject({
      response: { code: 'restoreRevokedPlatformAdmin', error: 'Conflict' },
      status: 409,
    });
    expect(await restoredMember('revoked')).toBeUndefined();
  });

  it('平台視角也不能還原已撤銷平台管理員的擁有者成員', async () => {
    const batchId = await deleteMember('revoked', 'owner', true);

    expect(await blockedBy(batchId)).toMatchObject({
      canRestore: false,
      restoreBlockedBy: 'revokedPlatformAdmin',
    });
    await expect(service.restore([batchId], actor)).rejects.toMatchObject({
      response: { code: 'restoreRevokedPlatformAdmin' },
      status: 409,
    });
    expect(await restoredMember('revoked')).toBeUndefined();
  });

  it('仍是平台管理員時可以還原', async () => {
    const batchId = await deleteMember('stillAdmin', 'owner', true);

    expect(await blockedBy(batchId, ownerScope)).toMatchObject({
      canRestore: true,
      restoreBlockedBy: null,
    });
    await service.restore([batchId], actor, ownerScope);

    expect(await restoredMember('stillAdmin')).toEqual({
      role: 'owner',
      joinedAsPlatformAdmin: true,
    });
  });

  it('一般成員照常還原', async () => {
    const batchId = await deleteMember('staff', 'member', false);

    await service.restore([batchId], actor, ownerScope);

    expect(await restoredMember('staff')).toEqual({
      role: 'member',
      joinedAsPlatformAdmin: false,
    });
  });

  const deleteStore = async (platformAdminId: string) => {
    const id = uuidv4();
    await db.insert(schema.organization).values({
      id,
      name: '信義門市',
      slug: id,
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '信義區',
      addressRegion: '臺北市',
      postalCode: '110',
      streetAddress: '市府路 1 號',
    });
    await db.insert(schema.member).values(
      [
        { userId: platformAdminId, role: 'owner' as const, flagged: true },
        { userId: 'staff', role: 'member' as const, flagged: false },
      ].map(({ userId, role, flagged }) => ({
        id: uuidv4(),
        organizationId: id,
        userId,
        role,
        joinedAsPlatformAdmin: flagged,
        createdAt: new Date(),
      })),
    );
    await db
      .insert(schema.team)
      .values({ id, name: '外場', organizationId: id, createdAt: new Date() });
    await db.insert(schema.teamMember).values(
      [platformAdminId, 'staff'].map((userId) => ({
        id: uuidv4(),
        teamId: id,
        userId,
      })),
    );
    await db.delete(schema.organization).where(eq(schema.organization.id, id));
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, id));

    return { id, batchId };
  };

  const storeRows = async (id: string) => ({
    organization: (
      await db
        .select({ id: schema.organization.id })
        .from(schema.organization)
        .where(eq(schema.organization.id, id))
    ).length,
    members: (
      await db.query.member.findMany({
        where: eq(schema.member.organizationId, id),
        columns: { userId: true },
      })
    )
      .map(({ userId }) => userId)
      .toSorted(),
    teamMembers: (
      await db.query.teamMember.findMany({
        where: eq(schema.teamMember.teamId, id),
        columns: { userId: true },
      })
    )
      .map(({ userId }) => userId)
      .toSorted(),
  });

  it('門市批次含已撤銷平台管理員的成員時照常還原，但不還原該成員與其團隊成員', async () => {
    const { id, batchId } = await deleteStore('revoked');

    expect(await blockedBy(batchId)).toMatchObject({
      tableName: 'organization',
      relatedCount: 3,
      canRestore: true,
      restoreBlockedBy: null,
    });
    await service.restore([batchId], actor);

    expect(await storeRows(id)).toEqual({
      organization: 1,
      members: ['staff'],
      teamMembers: ['staff'],
    });
    expect(
      await db
        .select()
        .from(deletedRecord)
        .where(eq(deletedRecord.batchId, batchId)),
    ).toEqual([]);
  });

  it('門市批次內的平台管理員仍是平台管理員時一併還原', async () => {
    const { id, batchId } = await deleteStore('stillAdmin');

    await service.restore([batchId], actor);

    expect(await storeRows(id)).toEqual({
      organization: 1,
      members: ['staff', 'stillAdmin'],
      teamMembers: ['staff', 'stillAdmin'],
    });
  });

  const createStore = async (organizationId: string) => {
    const teamId = uuidv4();
    await db.insert(schema.organization).values({
      id: organizationId,
      name: '大安門市',
      slug: organizationId,
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '大安區',
      addressRegion: '臺北市',
      postalCode: '106',
      streetAddress: '復興南路 1 號',
    });
    await db.insert(schema.team).values({
      id: teamId,
      name: '吧台',
      organizationId,
      createdAt: new Date(),
    });

    return teamId;
  };

  it('刪除的使用者還原時不還原其平台管理員身分加入的成員與該店的團隊成員，其他門市照常還原', async () => {
    const userId = uuidv4();
    const flaggedStore = uuidv4();
    const otherStore = uuidv4();
    const [flaggedTeam, otherTeam] = [
      await createStore(flaggedStore),
      await createStore(otherStore),
    ];
    await db.insert(schema.user).values({
      id: userId,
      name: 'former',
      email: `${userId}@example.com`,
      firstName: 'former',
      role: 'user',
    });
    await db.insert(schema.member).values(
      [
        { organizationId: flaggedStore, role: 'owner' as const, flagged: true },
        { organizationId: otherStore, role: 'member' as const, flagged: false },
      ].map(({ organizationId, role, flagged }) => ({
        id: uuidv4(),
        organizationId,
        userId,
        role,
        joinedAsPlatformAdmin: flagged,
        createdAt: new Date(),
      })),
    );
    await db.insert(schema.teamMember).values(
      [flaggedTeam, otherTeam].map((teamId) => ({
        id: uuidv4(),
        teamId,
        userId,
      })),
    );
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, userId));

    expect(await blockedBy(batchId)).toMatchObject({
      tableName: 'user',
      relatedCount: 2,
      canRestore: true,
      restoreBlockedBy: null,
    });
    await service.restore([batchId], actor);

    expect(
      await db.query.user.findFirst({
        where: eq(schema.user.id, userId),
        columns: { role: true },
      }),
    ).toEqual({ role: 'user' });
    expect(
      await db.query.member.findMany({
        where: eq(schema.member.userId, userId),
        columns: { organizationId: true },
      }),
    ).toEqual([{ organizationId: otherStore }]);
    expect(
      await db.query.teamMember.findMany({
        where: eq(schema.teamMember.userId, userId),
        columns: { teamId: true },
      }),
    ).toEqual([{ teamId: otherTeam }]);
  });

  it('刪除的使用者還原後，兩步驟驗證的設定也回來', async () => {
    const userId = uuidv4();
    await db.insert(schema.user).values({
      id: userId,
      name: 'secured',
      email: `${userId}@example.com`,
      firstName: 'secured',
      twoFactorEnabled: true,
    });
    await db.insert(schema.twoFactor).values({
      id: uuidv4(),
      backupCodes: 'codes',
      secret: 'secret',
      userId,
    });
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, userId));

    await service.restore([batchId], actor);

    expect(
      await db.query.user.findFirst({
        where: eq(schema.user.id, userId),
        columns: { twoFactorEnabled: true },
        with: { twoFactors: { columns: { backupCodes: true, secret: true } } },
      }),
    ).toEqual({
      twoFactorEnabled: true,
      twoFactors: [{ backupCodes: 'codes', secret: 'secret' }],
    });
  });

  it('批次根為已撤銷平台管理員的團隊成員且其成員同在批次時回 409', async () => {
    const teamId = await createStore(uuidv4());
    const [{ organizationId }] = await db
      .select({ organizationId: schema.team.organizationId })
      .from(schema.team)
      .where(eq(schema.team.id, teamId));
    const {
      rows: [{ batchId }],
    } = await db.execute<{ batchId: number }>(
      sql`SELECT (-nextval('deleted_record_batch_seq'))::int AS "batchId"`,
    );
    await db.insert(deletedRecord).values([
      {
        batchId,
        tableName: 'team_member',
        recordId: 'tm-revoked',
        data: { id: 'tm-revoked', team_id: teamId, user_id: 'revoked' },
      },
      {
        batchId,
        tableName: 'member',
        recordId: 'm-revoked',
        data: {
          id: 'm-revoked',
          organization_id: organizationId,
          user_id: 'revoked',
          role: 'owner',
          joined_as_platform_admin: true,
          created_at: '2026-01-01T00:00:00',
        },
      },
    ]);

    expect(await blockedBy(batchId)).toMatchObject({
      tableName: 'team_member',
      canRestore: false,
      restoreBlockedBy: 'revokedPlatformAdmin',
    });
    await expect(service.restore([batchId], actor)).rejects.toMatchObject({
      response: { code: 'restoreRevokedPlatformAdmin' },
      status: 409,
    });
  });
});

describe('DeletedRecordsService 目錄資料', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: DeletedRecordsService;
  const emit = vi.fn();
  const admin = { id: 'admin', name: 'admin', email: 'admin@example.com' };
  const storeScope = { organizationId: 'org1', role: 'owner', closed: false };

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit } as unknown as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org1', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(schema.catalogItem).values([
      { id: 'brand', name: { 'zh-TW': '品牌拿鐵' } },
      { id: 'local', ownerOrganizationId: 'org1', name: { 'zh-TW': '獨家' } },
    ]);
    await db.insert(schema.catalogModifierGroup).values({
      id: 'group',
      ownerOrganizationId: 'org1',
      displayName: { 'zh-TW': '甜度' },
    });
    await db.insert(schema.catalogModifier).values({
      id: 'sugar',
      catalogModifierGroupId: 'group',
      displayName: { 'zh-TW': '半糖' },
    });

    await db
      .delete(schema.catalogItem)
      .where(eq(schema.catalogItem.id, 'brand'));
    await db
      .delete(schema.catalogItem)
      .where(eq(schema.catalogItem.id, 'local'));
    await db
      .delete(schema.catalogModifier)
      .where(eq(schema.catalogModifier.id, 'sugar'));
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('門市獨家的目錄資料歸在擁有的門市，但只有平台管理員能還原', async () => {
    expect((await service.list({}, storeScope)).data).toEqual([]);
    expect(
      Object.fromEntries(
        (await service.list({})).data.map(
          ({ recordId, organizationName, canRestore }) => [
            recordId,
            { organizationName, canRestore },
          ],
        ),
      ),
    ).toEqual({
      brand: { organizationName: null, canRestore: true },
      local: { organizationName: 'Biru', canRestore: true },
      sugar: { organizationName: 'Biru', canRestore: true },
    });
  });

  it('平台管理員還原品牌品項', async () => {
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, 'brand'));

    await service.restore([batchId], admin);

    expect(
      await db
        .select({ id: schema.catalogItem.id })
        .from(schema.catalogItem)
        .where(eq(schema.catalogItem.id, 'brand')),
    ).toEqual([{ id: 'brand' }]);
  });

  it('刪除套餐群組或套餐品項後，群組與選項一起還原', async () => {
    await db.insert(schema.catalogItem).values([
      { id: 'set', name: { 'zh-TW': '午間套餐' } },
      { id: 'americano', name: { 'zh-TW': '美式' } },
    ]);
    await db.insert(schema.catalogItemComboGroup).values({
      id: 'drink',
      catalogItemId: 'set',
      displayName: { 'zh-TW': '飲品' },
      includedPrice: '90',
    });
    await db.insert(schema.catalogItemComboChoice).values({
      id: 'drink-americano',
      catalogItemComboGroupId: 'drink',
      choiceCatalogItemId: 'americano',
    });
    const batchOf = async (recordId: string) => {
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, recordId));
      return batchId;
    };

    await db
      .delete(schema.catalogItemComboGroup)
      .where(eq(schema.catalogItemComboGroup.id, 'drink'));
    const {
      data: [deletedGroup],
    } = await service.list({ sortBy: 'deletedAt', sortDirection: 'desc' });
    expect(deletedGroup).toMatchObject({
      recordId: 'drink',
      tableName: 'catalog_item_combo_group',
      canRestore: true,
    });
    await service.restore([await batchOf('drink')], admin);

    await db.delete(schema.catalogItem).where(eq(schema.catalogItem.id, 'set'));
    expect(await db.select().from(schema.catalogItemComboChoice)).toEqual([]);
    await service.restore([await batchOf('set')], admin);

    expect(
      await db.query.catalogItemComboGroup.findMany({
        columns: { id: true, includedPrice: true },
        with: { choices: { columns: { id: true, choiceCatalogItemId: true } } },
      }),
    ).toEqual([
      {
        id: 'drink',
        includedPrice: '90.00',
        choices: [{ id: 'drink-americano', choiceCatalogItemId: 'americano' }],
      },
    ]);

    await db
      .delete(schema.catalogItem)
      .where(inArray(schema.catalogItem.id, ['set', 'americano']));
  });

  describe('還原加購與套餐時檢查套餐與擁有者規則', () => {
    const displayName = { 'zh-TW': '飲品' };
    const addGroup = (
      catalogItemId: string,
      target:
        { choiceCatalogItemId: string } | { choiceCatalogSectionId: string },
    ) =>
      db.transaction(async (tx) => {
        const id = `${catalogItemId}-group`;
        await tx
          .insert(schema.catalogItemComboGroup)
          .values({ id, catalogItemId, displayName });
        await tx.insert(schema.catalogItemComboChoice).values({
          id: `${catalogItemId}-choice`,
          catalogItemComboGroupId: id,
          ...target,
        });
      });
    const addAddOn = (addOnCatalogItemId: string) =>
      db.insert(schema.catalogItemAddOn).values({
        id: 'rule-add-on',
        catalogItemId: 'rule-host',
        addOnCatalogItemId,
      });
    const removeGroup = (catalogItemId: string) =>
      db
        .delete(schema.catalogItemComboGroup)
        .where(eq(schema.catalogItemComboGroup.catalogItemId, catalogItemId));
    const removeItem = (id: string) =>
      db.delete(schema.catalogItem).where(eq(schema.catalogItem.id, id));
    const restore = async (recordId: string) => {
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, recordId));
      await service.restore([batchId], admin);
    };
    const rejected = {
      status: 409,
      response: { code: 'restoreCatalogOptionsInvalid' },
    };

    beforeEach(async () => {
      await db.insert(schema.catalogItem).values(
        ['rule-set', 'rule-host', 'rule-tea', 'rule-cake'].map((id) => ({
          id,
          name: { 'zh-TW': id },
        })),
      );
    });

    afterEach(async () => {
      await db
        .delete(schema.catalogItem)
        .where(sql`${schema.catalogItem.id} like 'rule-%'`);
      await db.delete(schema.catalogSection);
      await db.delete(deletedRecord);
    });

    it('品項已被直接列為加購時，不能還原它的套餐群組，也不留下任何變更', async () => {
      await addGroup('rule-set', { choiceCatalogItemId: 'rule-tea' });
      await removeGroup('rule-set');
      await addAddOn('rule-set');

      await expect(restore('rule-set-group')).rejects.toMatchObject(rejected);
      expect(await db.select().from(schema.catalogItemComboGroup)).toEqual([]);

      await db.delete(schema.catalogItemAddOn);
      await restore('rule-set-group');
      expect(
        await db.select().from(schema.catalogItemComboChoice),
      ).toHaveLength(1);
    });

    it('品項已被別的套餐直接列為選項時，不能還原它的套餐群組', async () => {
      await addGroup('rule-set', { choiceCatalogItemId: 'rule-tea' });
      await removeGroup('rule-set');
      await addGroup('rule-host', { choiceCatalogItemId: 'rule-set' });

      await expect(restore('rule-set-group')).rejects.toMatchObject(rejected);
    });

    it('加購或選項的目標已變成套餐時不能還原', async () => {
      await addAddOn('rule-tea');
      await db.delete(schema.catalogItemAddOn);
      await addGroup('rule-set', { choiceCatalogItemId: 'rule-tea' });
      await removeGroup('rule-set');
      await addGroup('rule-tea', { choiceCatalogItemId: 'rule-cake' });

      await expect(restore('rule-add-on')).rejects.toMatchObject(rejected);
      await expect(restore('rule-set-group')).rejects.toMatchObject(rejected);
    });

    it('品牌品項的加購或選項不能還原成引用獨家品項或分類', async () => {
      await db.insert(schema.catalogSection).values({
        id: 'rule-section',
        name: displayName,
      });
      await addAddOn('rule-tea');
      await db.delete(schema.catalogItemAddOn);
      await addGroup('rule-set', { choiceCatalogSectionId: 'rule-section' });
      await removeGroup('rule-set');
      await db
        .update(schema.catalogItem)
        .set({ ownerOrganizationId: 'org1' })
        .where(eq(schema.catalogItem.id, 'rule-tea'));
      await db
        .update(schema.catalogSection)
        .set({ ownerOrganizationId: 'org1' });

      await expect(restore('rule-add-on')).rejects.toMatchObject(rejected);
      await expect(restore('rule-set-group')).rejects.toMatchObject(rejected);
    });

    it('還原品項時連帶檢查隨它還原、屬於別的套餐的選項', async () => {
      await addGroup('rule-set', { choiceCatalogItemId: 'rule-tea' });
      await removeItem('rule-tea');
      await restore('rule-tea');
      expect(
        await db.select().from(schema.catalogItemComboChoice),
      ).toHaveLength(1);

      await db.delete(deletedRecord);
      await db
        .update(schema.catalogItem)
        .set({ ownerOrganizationId: 'org1' })
        .where(inArray(schema.catalogItem.id, ['rule-set', 'rule-tea']));
      await removeItem('rule-tea');
      await db
        .update(schema.catalogItem)
        .set({ ownerOrganizationId: null })
        .where(eq(schema.catalogItem.id, 'rule-set'));

      await expect(restore('rule-tea')).rejects.toMatchObject(rejected);
    });
  });

  describe('還原品項媒體', () => {
    const cover = 'https://images.example.com/cover.webp';
    const latestBatch = async () => {
      const {
        data: [batch],
      } = await service.list({ sortBy: 'deletedAt', sortDirection: 'desc' });
      return batch;
    };
    const mediaIds = async () =>
      (
        await db
          .select({ id: schema.catalogMedia.id })
          .from(schema.catalogMedia)
      ).map(({ id }) => id);

    beforeEach(async () => {
      await db.delete(deletedRecord);
      await db.delete(schema.auditLog);
      await db.insert(schema.catalogItem).values({
        id: 'media-item',
        name: { 'zh-TW': '拿鐵' },
        image: cover,
      });
      await db.insert(schema.catalogModifierGroup).values({
        id: 'media-group',
        ownerOrganizationId: 'org1',
        displayName: { 'zh-TW': '配料' },
      });
      await db.insert(schema.catalogModifier).values({
        id: 'media-pearl',
        catalogModifierGroupId: 'media-group',
        displayName: { 'zh-TW': '珍珠' },
        image: cover,
      });
    });

    afterEach(async () => {
      await db
        .delete(schema.catalogItem)
        .where(eq(schema.catalogItem.id, 'media-item'));
      await db
        .delete(schema.catalogModifierGroup)
        .where(eq(schema.catalogModifierGroup.id, 'media-group'));
      await db.delete(deletedRecord);
      await db.delete(schema.auditLog);
    });

    it.each([
      {
        owner: { catalogItemId: 'media-item' },
        resource: 'catalogItem',
        resourceId: 'media-item',
        label: { 'zh-TW': '拿鐵' },
        organizationName: null,
      },
      {
        owner: { catalogModifierId: 'media-pearl' },
        resource: 'catalogModifier',
        resourceId: 'media-pearl',
        label: { 'zh-TW': '珍珠' },
        organizationName: 'Biru',
      },
    ])(
      '以 $resource 的名稱與門市列出，還原後記在它的異動紀錄',
      async ({ owner, resource, resourceId, label, organizationName }) => {
        await db
          .insert(schema.catalogMedia)
          .values({ id: 'photo', ...owner, image: cover });
        await db.delete(schema.catalogMedia);

        const batch = await latestBatch();
        expect(batch).toMatchObject({
          tableName: 'catalog_media',
          recordId: 'photo',
          label,
          organizationName,
          canRestore: true,
        });
        await service.restore([batch.batchId], admin);

        expect(await mediaIds()).toEqual(['photo']);
        expect(await db.select().from(schema.auditLog)).toEqual([
          expect.objectContaining({
            action: 'update',
            resource,
            resourceId,
            changes: expect.objectContaining({
              image: { before: null, after: cover },
            }),
          }),
        ]);
      },
    );

    it('連同品項一起刪除的圖片隨品項還原', async () => {
      await db.insert(schema.catalogMedia).values({
        id: 'photo',
        catalogItemId: 'media-item',
        image: cover,
      });
      await db
        .delete(schema.catalogItem)
        .where(eq(schema.catalogItem.id, 'media-item'));

      await service.restore([(await latestBatch()).batchId], admin);

      expect(await mediaIds()).toEqual(['photo']);
    });

    it('還原後會超過上限或沒有封面時不能還原，也不留下任何變更', async () => {
      const photos = (from: number, length: number) =>
        Array.from({ length }, (_, index) => ({
          id: `photo-${from + index}`,
          catalogItemId: 'media-item',
          image: cover,
        }));
      const rejected = {
        status: 409,
        response: { code: 'restoreCatalogMediaInvalid' },
      };
      await db.insert(schema.catalogMedia).values(photos(0, 1));
      await db.delete(schema.catalogMedia);
      const { batchId } = await latestBatch();

      await db.insert(schema.catalogMedia).values(photos(1, 10));
      await expect(service.restore([batchId], admin)).rejects.toMatchObject(
        rejected,
      );
      expect(await mediaIds()).toHaveLength(10);

      await db.delete(schema.catalogMedia);
      await db
        .update(schema.catalogItem)
        .set({ image: null })
        .where(eq(schema.catalogItem.id, 'media-item'));
      await expect(service.restore([batchId], admin)).rejects.toMatchObject(
        rejected,
      );

      await db
        .update(schema.catalogItem)
        .set({ image: cover })
        .where(eq(schema.catalogItem.id, 'media-item'));
      await service.restore([batchId], admin);
      expect(await mediaIds()).toEqual(['photo-0']);
    });
  });

  it('連同門市上架列與覆寫列一起刪的目錄資料，仍以目錄資料列出並可還原', async () => {
    await db.insert(schema.menu).values({
      id: 'menu',
      organizationId: 'org1',
      name: { 'zh-TW': '菜單' },
    });
    await db.insert(schema.catalogItem).values([
      { id: 'mocha', name: { 'zh-TW': '摩卡' } },
      { id: 'scone', name: { 'zh-TW': '司康' } },
    ]);
    await db.insert(schema.catalogItemAddOn).values({
      id: 'link',
      catalogItemId: 'scone',
      addOnCatalogItemId: 'mocha',
    });
    await db.insert(schema.catalogModifierGroup).values({
      id: 'ice',
      displayName: { 'zh-TW': '冰塊' },
    });
    await db.insert(schema.catalogItemModifierGroup).values({
      id: 'group-link',
      catalogItemId: 'scone',
      catalogModifierGroupId: 'ice',
    });
    await db.insert(schema.catalogModifier).values(
      ['less', 'none'].map((id) => ({
        id,
        catalogModifierGroupId: 'ice',
        displayName: { 'zh-TW': id },
      })),
    );
    await db.insert(schema.menuItem).values({
      id: 'listing',
      menuId: 'menu',
      catalogItemId: 'mocha',
    });
    await db.insert(schema.offer).values({
      id: 'listing-offer',
      menuItemId: 'listing',
      price: '100',
    });
    await db.insert(schema.modifier).values(
      ['less', 'none'].map((id) => ({
        id: `${id}-override`,
        menuId: 'menu',
        catalogModifierId: id,
      })),
    );
    await db.insert(schema.auditLog).values([
      ...['mocha', 'less', 'ice'].map((resourceId) => ({
        id: `audit-${resourceId}`,
        actorId: admin.id,
        actorName: admin.name,
        actorEmail: admin.email,
        resource: 'catalogItem' as const,
        resourceId,
        action: 'delete' as const,
        changes: {},
      })),
      {
        id: 'audit-scone',
        actorId: admin.id,
        actorName: admin.name,
        actorEmail: admin.email,
        resource: 'catalogItem',
        resourceId: 'scone',
        action: 'update',
        changes: {},
      },
    ]);

    await db
      .delete(schema.catalogItemAddOn)
      .where(eq(schema.catalogItemAddOn.id, 'link'));
    await db
      .delete(schema.catalogItemModifierGroup)
      .where(eq(schema.catalogItemModifierGroup.id, 'group-link'));
    await db.transaction(async (tx) => {
      await tx
        .delete(schema.menuItem)
        .where(eq(schema.menuItem.catalogItemId, 'mocha'));
      await tx
        .delete(schema.catalogItem)
        .where(eq(schema.catalogItem.id, 'mocha'));
    });
    await db.transaction(async (tx) => {
      await tx
        .delete(schema.modifier)
        .where(eq(schema.modifier.catalogModifierId, 'less'));
      await tx
        .delete(schema.catalogModifier)
        .where(eq(schema.catalogModifier.id, 'less'));
    });
    await db.transaction(async (tx) => {
      await tx
        .delete(schema.modifier)
        .where(eq(schema.modifier.catalogModifierId, 'none'));
      await tx
        .delete(schema.catalogModifierGroup)
        .where(eq(schema.catalogModifierGroup.id, 'ice'));
    });

    const { data } = await service.list({
      sortBy: 'deletedAt',
      sortDirection: 'desc',
    });
    expect(
      Object.fromEntries(
        data
          .slice(0, 5)
          .map(({ recordId, tableName, organizationName, deletedByEmail }) => [
            recordId,
            { tableName, organizationName, deletedByEmail },
          ]),
      ),
    ).toEqual({
      link: {
        tableName: 'catalog_item_add_on',
        organizationName: null,
        deletedByEmail: admin.email,
      },
      'group-link': {
        tableName: 'catalog_item_modifier_group',
        organizationName: null,
        deletedByEmail: admin.email,
      },
      mocha: {
        tableName: 'catalog_item',
        organizationName: null,
        deletedByEmail: admin.email,
      },
      less: {
        tableName: 'catalog_modifier',
        organizationName: null,
        deletedByEmail: admin.email,
      },
      ice: {
        tableName: 'catalog_modifier_group',
        organizationName: null,
        deletedByEmail: admin.email,
      },
    });

    expect((await service.list({}, storeScope)).data).toEqual([]);

    emit.mockClear();
    await service.restore(
      [data.find(({ recordId }) => recordId === 'mocha')!.batchId],
      admin,
    );

    expect(
      await db
        .select({
          id: schema.offer.id,
          catalogItemId: schema.menuItem.catalogItemId,
        })
        .from(schema.offer)
        .innerJoin(
          schema.menuItem,
          eq(schema.menuItem.id, schema.offer.menuItemId),
        ),
    ).toEqual([{ id: 'listing-offer', catalogItemId: 'mocha' }]);
    expect(
      await db
        .select({
          resource: schema.auditLog.resource,
          resourceId: schema.auditLog.resourceId,
        })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'create')),
    ).toContainEqual({ resource: 'catalogItem', resourceId: 'mocha' });
    expect(emit.mock.calls).toEqual([
      ['menu.updated', { organizationId: 'org1' }],
    ]);
  });

  it('還原自動促銷後推播給適用的門市', async () => {
    await db.insert(schema.promotion).values({
      id: 'tea-time',
      applicableOrganizationIds: ['org1'],
      catalogItemIds: ['latte'],
      catalogSectionIds: [],
      discountType: 'percentage',
      discountValue: '10',
      name: { 'zh-TW': '下午茶' },
    });
    await db
      .delete(schema.promotion)
      .where(eq(schema.promotion.id, 'tea-time'));
    const [{ batchId }] = await db
      .select({ batchId: deletedRecord.batchId })
      .from(deletedRecord)
      .where(eq(deletedRecord.recordId, 'tea-time'));
    emit.mockClear();
    await service.restore([batchId], admin);

    expect(emit.mock.calls).toEqual([
      ['menu.updated', { organizationId: 'org1' }],
    ]);
  });

  it('還原食譜或食譜材料後推播，點餐頁才會補回過敏原與產地', async () => {
    await db.insert(schema.ingredient).values({
      id: 'milk',
      name: { 'zh-TW': '鮮奶' },
      organizationId: 'org1',
      unitCode: 'GRM',
    });
    await db.insert(schema.recipe).values({
      id: 'latte-recipe',
      name: { 'zh-TW': '拿鐵' },
      organizationId: 'org1',
    });
    await db.insert(schema.recipeIngredient).values({
      id: 'latte-milk',
      ingredientId: 'milk',
      recipeId: 'latte-recipe',
      requiredQuantity: '1',
    });

    for (const table of ['recipe_ingredient', 'recipe']) {
      await client.exec(`delete from ${table}`);
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.tableName, table));
      emit.mockClear();

      await service.restore([batchId], admin);

      expect(emit.mock.calls).toEqual([
        ['menu.updated', { organizationId: 'org1' }],
      ]);
    }
  });

  it('還原品牌目錄的選項與連結後，只推給有上架受影響品項的門市', async () => {
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('tea-store', 'Tea', 'tea', now(), 'TW', '桃園市', '大園區', '中正東路一段'), ('cake-store', 'Cake', 'cake', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(schema.menu).values(
      ['tea-store', 'cake-store'].map((organizationId) => ({
        id: `${organizationId}-menu`,
        organizationId,
        name: { 'zh-TW': '菜單' },
      })),
    );
    await db.insert(schema.catalogItem).values(
      ['tea', 'cake'].map((id) => ({
        id,
        name: { 'zh-TW': id },
      })),
    );
    await db.insert(schema.menuItem).values([
      {
        id: 'tea-listing',
        menuId: 'tea-store-menu',
        catalogItemId: 'tea',
      },
      {
        id: 'cake-listing',
        menuId: 'cake-store-menu',
        catalogItemId: 'cake',
      },
    ]);
    await db.insert(schema.catalogModifierGroup).values({
      id: 'topping',
      displayName: { 'zh-TW': '配料' },
    });
    await db.insert(schema.catalogModifier).values({
      id: 'pearl',
      catalogModifierGroupId: 'topping',
      displayName: { 'zh-TW': '珍珠' },
    });
    await db.insert(schema.catalogItemModifierGroup).values({
      id: 'tea-topping',
      catalogItemId: 'tea',
      catalogModifierGroupId: 'topping',
    });

    const restoreDeleted = async (recordId: string) => {
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, recordId));
      emit.mockClear();
      await service.restore([batchId], admin);

      return emit.mock.calls;
    };
    const pushedToTeaStore = [
      ['menu.updated', { organizationId: 'tea-store' }],
    ];

    await db
      .delete(schema.catalogModifier)
      .where(eq(schema.catalogModifier.id, 'pearl'));
    expect(await restoreDeleted('pearl')).toEqual(pushedToTeaStore);

    await db
      .delete(schema.catalogItemModifierGroup)
      .where(eq(schema.catalogItemModifierGroup.id, 'tea-topping'));
    expect(await restoreDeleted('tea-topping')).toEqual(pushedToTeaStore);
  });

  it('還原品項時把門市食譜接回上架列，已改綁別處的食譜不動', async () => {
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('recipe-store', 'Recipe', 'recipe', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(schema.menu).values({
      id: 'recipe-menu',
      organizationId: 'recipe-store',
      name: { 'zh-TW': '菜單' },
    });
    await db.insert(schema.catalogModifierGroup).values({
      id: 'recipe-group',
      displayName: { 'zh-TW': '加料' },
    });
    await db.insert(schema.catalogModifier).values({
      id: 'recipe-pearl',
      catalogModifierGroupId: 'recipe-group',
      displayName: { 'zh-TW': '珍珠' },
    });
    await db.insert(schema.modifier).values({
      id: 'recipe-pearl-override',
      menuId: 'recipe-menu',
      catalogModifierId: 'recipe-pearl',
    });
    const items = [
      'bound',
      'to-item',
      'to-modifier',
      'to-ingredient',
      'to-packaging',
    ];
    await db.insert(schema.catalogItem).values(
      [...items, 'other-item'].map((id) => ({
        id: `recipe-${id}`,
        name: { 'zh-TW': id },
      })),
    );
    await db.insert(schema.menuItem).values(
      [...items, 'other-item'].map((id) => ({
        id: `listing-${id}`,
        menuId: 'recipe-menu',
        catalogItemId: `recipe-${id}`,
      })),
    );
    await db.insert(schema.recipe).values(
      items.map((id) => ({
        id,
        menuItemId: `listing-${id}`,
        name: { 'zh-TW': id },
        organizationId: 'recipe-store',
      })),
    );
    const bindings = async () =>
      Object.fromEntries(
        (
          await db
            .select({
              id: schema.recipe.id,
              menuItemId: schema.recipe.menuItemId,
            })
            .from(schema.recipe)
            .where(inArray(schema.recipe.id, items))
        ).map(({ id, menuItemId }) => [id, menuItemId]),
      );

    const catalog = new CatalogService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
    );
    for (const id of items) {
      await db.insert(schema.offer).values({
        id: `offer-${id}`,
        menuItemId: `listing-${id}`,
        price: '100',
        availability: 'Discontinued',
      });
      await catalog.deleteItem(`recipe-${id}`);
    }
    expect(await bindings()).toEqual(
      Object.fromEntries(items.map((id) => [id, null])),
    );

    await db
      .update(schema.recipe)
      .set({ menuItemId: 'listing-other-item' })
      .where(eq(schema.recipe.id, 'to-item'));
    await db
      .update(schema.recipe)
      .set({ modifierId: 'recipe-pearl-override' })
      .where(eq(schema.recipe.id, 'to-modifier'));
    await db.insert(schema.ingredient).values({
      id: 'homemade',
      name: { 'zh-TW': '自製糖漿' },
      organizationId: 'recipe-store',
      recipeId: 'to-ingredient',
      unitCode: 'GRM',
    });

    await db.insert(schema.takeawayPackaging).values({
      id: 'cup',
      cupSeal: 'lid',
      cupSize: '12oz',
      organizationId: 'recipe-store',
      recipeId: 'to-packaging',
      servingTemperature: 'Hot',
    });

    for (const id of items) {
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, `recipe-${id}`));
      await service.restore([batchId], admin);
    }

    expect(await bindings()).toEqual({
      bound: 'listing-bound',
      'to-item': 'listing-other-item',
      'to-modifier': null,
      'to-ingredient': null,
      'to-packaging': null,
    });
  });

  it('同一品項在多間門市的上架列各自接回食譜與報廢紀錄，單獨刪除上架列也一樣', async () => {
    const stores = ['multi-a', 'multi-b'];
    for (const id of stores)
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
    await db.insert(schema.menu).values(
      stores.map((id) => ({
        id: `${id}-menu`,
        organizationId: id,
        name: { 'zh-TW': '菜單' },
      })),
    );
    await db
      .insert(schema.catalogItem)
      .values({ id: 'multi', name: { 'zh-TW': '抹茶' } });
    await db.insert(schema.menuItem).values(
      stores.map((id) => ({
        id: `${id}-listing`,
        menuId: `${id}-menu`,
        catalogItemId: 'multi',
      })),
    );
    await db.insert(schema.recipe).values(
      stores.map((id) => ({
        id: `${id}-recipe`,
        menuItemId: `${id}-listing`,
        name: { 'zh-TW': '抹茶' },
        organizationId: id,
      })),
    );
    await db.insert(schema.ingredient).values(
      stores.map((id) => ({
        id: `${id}-matcha`,
        name: { 'zh-TW': '抹茶粉' },
        organizationId: id,
        unitCode: 'GRM' as const,
      })),
    );
    await db.insert(schema.inventoryTransaction).values(
      stores.map((id) => ({
        id: `${id}-waste`,
        ingredientId: `${id}-matcha`,
        organizationId: id,
        quantity: '-1',
        wasteMenuItemId: `${id}-listing`,
      })),
    );
    const linked = async () =>
      [
        ...(await db
          .select({ listing: schema.recipe.menuItemId })
          .from(schema.recipe)
          .where(inArray(schema.recipe.organizationId, stores))
          .orderBy(schema.recipe.id)),
        ...(await db
          .select({ listing: schema.inventoryTransaction.wasteMenuItemId })
          .from(schema.inventoryTransaction)
          .where(inArray(schema.inventoryTransaction.organizationId, stores))
          .orderBy(schema.inventoryTransaction.id)),
      ].map(({ listing }) => listing);
    const all = [...stores, ...stores].map((id) => `${id}-listing`);
    const restore = async (recordId: string) => {
      const [{ batchId }] = await db
        .select({ batchId: deletedRecord.batchId })
        .from(deletedRecord)
        .where(eq(deletedRecord.recordId, recordId));
      await service.restore([batchId], admin);
    };

    await db.insert(schema.offer).values(
      stores.map((id) => ({
        id: `${id}-offer`,
        menuItemId: `${id}-listing`,
        price: '100',
        availability: 'Discontinued' as const,
      })),
    );
    await new CatalogService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
    ).deleteItem('multi');
    expect(await linked()).toEqual([null, null, null, null]);
    await restore('multi');
    expect(await linked()).toEqual(all);

    await new MenusService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
    ).deleteMenuItem({ id: 'multi-a-listing' });
    expect(await linked()).toEqual([
      null,
      'multi-b-listing',
      null,
      'multi-b-listing',
    ]);
    await restore('multi-a-listing');
    expect(await linked()).toEqual(all);
  });
});

describe('DeletedRecordsService 沒有自己名稱的資料', () => {
  let client: PGlite;
  let service: DeletedRecordsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DeletedRecordsService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as EventEmitter2,
      {} as never,
      {} as never,
      {} as never,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org1', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await db.insert(schema.catalogSection).values({
      id: 'desserts',
      name: { 'zh-TW': '甜點' },
    });
    await db.insert(schema.catalogItem).values([
      { id: 'latte', name: { 'zh-TW': '拿鐵' } },
      { id: 'scone', name: { 'zh-TW': '司康' } },
      { id: 'cookie', name: { 'zh-TW': '餅乾' } },
    ]);
    await db.insert(schema.catalogItemAddOn).values([
      {
        id: 'catalog-add-item',
        catalogItemId: 'latte',
        addOnCatalogItemId: 'scone',
      },
      {
        id: 'catalog-add-section',
        catalogItemId: 'latte',
        addOnCatalogSectionId: 'desserts',
      },
    ]);
    await db.insert(schema.catalogModifierGroup).values({
      id: 'catalog-ice',
      displayName: { 'zh-TW': '冰塊' },
    });
    await db.insert(schema.catalogItemModifierGroup).values({
      id: 'catalog-group-link',
      catalogItemId: 'latte',
      catalogModifierGroupId: 'catalog-ice',
    });
    await db.insert(schema.menu).values({
      id: 'menu',
      organizationId: 'org1',
      name: { 'zh-TW': '菜單' },
    });
    await db.insert(schema.menuSection).values({
      id: 'store-desserts',
      menuId: 'menu',
      catalogSectionId: 'desserts',
    });
    await db.insert(schema.menuItem).values([
      { id: 'store-scone', menuId: 'menu', catalogItemId: 'scone' },
      { id: 'store-cookie', menuId: 'menu', catalogItemId: 'cookie' },
    ]);
    await db.insert(schema.ingredient).values(
      ['鮮奶', '可可粉'].map((name) => ({
        id: name,
        name: { 'zh-TW': name },
        organizationId: 'org1',
        unitCode: 'GRM' as const,
      })),
    );
    await db.insert(schema.recipe).values({
      id: 'recipe',
      organizationId: 'org1',
      name: { 'zh-TW': '配方' },
    });
    await db.insert(schema.recipeIngredient).values(
      ['鮮奶', '可可粉'].map((name) => ({
        id: `use-${name}`,
        recipeId: 'recipe',
        ingredientId: name,
        requiredQuantity: '1',
      })),
    );
    await db.insert(banner).values([
      { id: 'banner-url', image: 'x', url: 'https://example.com/summer' },
      {
        id: 'banner-alt',
        image: 'x',
        alt: { 'zh-TW': '夏季' },
        url: 'https://example.com/alt',
      },
      { id: 'banner-none', image: 'x' },
    ]);

    for (const statement of [
      `delete from catalog_item_add_on where id = 'catalog-add-item'`,
      `delete from catalog_item_add_on where id = 'catalog-add-section'`,
      `delete from catalog_item_modifier_group`,
      `delete from recipe_ingredient where id = 'use-鮮奶'`,
      `delete from recipe_ingredient where id = 'use-可可粉'`,
      `delete from banner where id = 'banner-url'`,
      `delete from banner where id = 'banner-alt'`,
      `delete from banner where id = 'banner-none'`,
      `delete from menu_section where id = 'store-desserts'`,
      `delete from menu_item where id = 'store-scone'`,
      `delete from menu_item where id = 'store-cookie'`,
      `delete from catalog_item where id = 'cookie'`,
      `delete from ingredient where id = '可可粉'`,
    ])
      await client.exec(statement);
    await db.insert(deletedRecord).values({
      batchId: -1,
      tableName: 'recipe_ingredient',
      recordId: 'use-gone',
      data: { recipe_id: 'recipe', ingredient_id: 'gone' },
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const labels = async (quickFilterValue?: string) =>
    Object.fromEntries(
      (await service.list({ limit: 50, quickFilterValue })).data.map(
        ({ recordId, label }) => [recordId, label],
      ),
    );

  it('取連到的列的名稱，那一列也刪了就取它的刪除紀錄，都找不到時為 null', async () => {
    expect(await labels()).toMatchObject({
      'catalog-add-item': { 'zh-TW': '司康' },
      'catalog-add-section': { 'zh-TW': '甜點' },
      'catalog-group-link': { 'zh-TW': '冰塊' },
      'store-scone': { 'zh-TW': '司康' },
      'store-cookie': { 'zh-TW': '餅乾' },
      'store-desserts': { 'zh-TW': '甜點' },
      'use-鮮奶': { 'zh-TW': '鮮奶' },
      'use-可可粉': { 'zh-TW': '可可粉' },
      'use-gone': null,
      'banner-url': 'https://example.com/summer',
      'banner-alt': { 'zh-TW': '夏季' },
      'banner-none': null,
    });
  });

  it('快速搜尋比對連到的名稱與 banner 網址', async () => {
    expect(Object.keys(await labels('司康')).toSorted()).toEqual([
      'catalog-add-item',
      'store-scone',
    ]);
    expect(Object.keys(await labels('鮮奶'))).toEqual(['use-鮮奶']);
    expect(Object.keys(await labels('example.com'))).toEqual(['banner-url']);
  });
});
