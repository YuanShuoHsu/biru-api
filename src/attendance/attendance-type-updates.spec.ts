import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import { AttendanceShiftTypesService } from './attendance-shift-types.service.js';

const owner: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

const failsWith = (code: string) => ({ response: { code } });

describe('假別與班別只更新送來的欄位（PGlite）', () => {
  let client: PGlite;
  let leaves: AttendanceLeavesService;
  let shiftTypes: AttendanceShiftTypesService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema }) as unknown as DrizzleDB;
    await migrate(db as never, { migrationsFolder: './drizzle' });
    leaves = new AttendanceLeavesService(db);
    shiftTypes = new AttendanceShiftTypesService(db);
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance, enabled) values
        ('birthday', 'org', '生日假', 'custom', 50, false, false),
        ('sick', 'org', '普通傷病假', 'sick', 80, null, true);
      insert into attendance_shift_type (id, organization_id, name, start_time, end_time) values
        ('early', 'org', '早班', '08:00', '16:00');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('自訂假別只改名稱時，給薪比例、額度與停用狀態不變', async () => {
    await expect(
      leaves.saveLeaveType(owner, { name: '生日當月假' }, 'birthday'),
    ).resolves.toMatchObject({
      enabled: false,
      name: '生日當月假',
      paidPercent: 50,
      requiresBalance: false,
    });
    await expect(
      leaves.saveLeaveType(owner, { paidPercent: 100 }, 'birthday'),
    ).resolves.toMatchObject({ name: '生日當月假', paidPercent: 100 });
    await expect(
      leaves.saveLeaveType(owner, { paidPercent: null }, 'birthday'),
    ).rejects.toMatchObject(failsWith('leavePolicyRulesRequired'));
  });

  it('法定假別沒送給薪比例時不變，送 null 才改回法定比例', async () => {
    await expect(
      leaves.saveLeaveType(owner, {}, 'sick'),
    ).resolves.toMatchObject({ paidPercent: 80 });
    await expect(
      leaves.saveLeaveType(owner, { paidPercent: null }, 'sick'),
    ).resolves.toMatchObject({ paidPercent: null });
  });

  it('班別只改名稱時時間不變，只改一端時以合併後的時間檢查', async () => {
    const early = async () => (await shiftTypes.shiftTypes(owner, {})).data[0];
    await shiftTypes.updateShiftType(owner, 'early', { name: '開店班' });
    expect(await early()).toMatchObject({
      endTime: '16:00',
      name: '開店班',
      startTime: '08:00',
    });
    await expect(
      shiftTypes.updateShiftType(owner, 'early', { startTime: '16:00' }),
    ).rejects.toMatchObject(failsWith('invalidInterval'));
    await shiftTypes.updateShiftType(owner, 'early', { startTime: '09:00' });
    expect(await early()).toMatchObject({
      endTime: '16:00',
      startTime: '09:00',
    });
  });
});
