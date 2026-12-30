import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceEmployeesService } from './attendance-employees.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const actorOf = (organizationId: string): AttendanceActor => ({
  organizationId,
  userId: 'owner',
  role: 'owner',
});

const at = (date: string, time: string) => `${date}T${time}:00+08:00`;

const range = {
  from: at('2027-03-01', '00:00'),
  to: at('2027-03-08', '00:00'),
};

describe('同一位員工在多間門市任職（PGlite）', () => {
  let client: PGlite;
  let shifts: AttendanceShiftsService;
  let employees: AttendanceEmployeesService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const drizzleDB = db as unknown as DrizzleDB;
    shifts = new AttendanceShiftsService(drizzleDB, new EventEmitter2());
    employees = Object.assign(
      Object.create(
        AttendanceEmployeesService.prototype,
      ) as AttendanceEmployeesService,
      { db: drizzleDB },
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", statutory_holiday cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      select id, id, id, now(), 'TW', '桃園市', '大園區', '中正東路一段'
      from unnest(array['direct-a', 'direct-b', 'franchise-a', 'franchise-b']) id;
      insert into organization_operating_type (organization_id, operating_type) values
        ('direct-a', 'direct'), ('direct-b', 'direct'),
        ('franchise-a', 'franchise'), ('franchise-b', 'franchise');
      insert into "user" (id, name, first_name, email) values
        ('owner', 'Owner', 'Owner', 'owner@example.com'),
        ('amy', 'Amy', 'Amy', 'amy@example.com');
      insert into statutory_holiday (date, name) values ('2027-01-01', '開國紀念日');
      insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips, overtime_agreed_from)
      select id, 25, 121, 100, '{}', '2026-01-01' from organization;
      insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at)
      select 'amy-' || id, id, 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00' from organization;
      insert into attendance_store_travel (organization_id, other_organization_id, minutes)
      values ('direct-a', 'direct-b', 30);
    `);
  });

  const schedule = (
    organizationId: string,
    date: string,
    [startsAt, endsAt]: [string, string],
    dayKind: 'workday' | 'restDay' = 'workday',
  ) =>
    shifts.createShifts(actorOf(organizationId), [
      {
        employeeId: `amy-${organizationId}`,
        startsAt: at(date, startsAt),
        endsAt: at(date, endsAt),
        dayKind,
      },
    ]);

  const rejectsWith = (promise: Promise<unknown>, code: string) =>
    expect(promise).rejects.toMatchObject({ response: { code } });

  it('同雇主的兩間店當天合計超過 12 小時就不能排，並計入交通時間', async () => {
    await schedule('direct-a', '2027-03-01', ['08:00', '16:30']);

    // 8 小時 + 交通 30 分 + 4 小時 = 12.5 小時
    await rejectsWith(
      schedule('direct-b', '2027-03-01', ['17:00', '21:00']),
      'scheduledDailyHoursExceeded',
    );
    await schedule('direct-b', '2027-03-01', ['17:00', '20:30']);
  });

  it('各店分開看都沒超過，合計超過 46 小時就擋', async () => {
    const days = Array.from({ length: 31 }, (_, index) => index + 1)
      .map((day) => `2027-03-${String(day).padStart(2, '0')}`)
      .filter((date) => ![0, 6].includes(new Date(date).getUTCDay()));
    let blockedOn: string | undefined;
    for (const date of days) {
      await schedule('direct-a', date, ['08:00', '16:30']);
      try {
        await schedule('direct-b', date, ['17:00', '20:00']);
      } catch (error) {
        expect(error).toMatchObject({
          response: { code: 'monthlyOvertimeExceeded' },
        });
        blockedOn = date;
        break;
      }
    }

    // 每天加班 3.5 小時（含交通），第 14 個工作日會到 49 小時
    expect(blockedOn).toBe(days[13]);
  });

  it('每週例假與休息日、隔日 11 小時休息跨店一起看', async () => {
    for (const day of ['01', '02', '03', '04', '05'])
      await schedule('direct-a', `2027-03-${day}`, ['14:00', '22:00']);

    await rejectsWith(
      schedule('direct-b', '2027-03-06', ['12:00', '16:00']),
      'weeklyRestRequired',
    );
    await rejectsWith(
      schedule('direct-b', '2027-03-06', ['08:00', '12:00'], 'restDay'),
      'shiftRestTooShort',
    );
    await schedule('direct-b', '2027-03-06', ['12:00', '16:00'], 'restDay');
  });

  it('時段重疊、交通時間不夠或還沒設定時說明原因', async () => {
    await schedule('direct-a', '2027-03-01', ['08:00', '12:00']);

    await rejectsWith(
      schedule('direct-b', '2027-03-01', ['11:00', '15:00']),
      'overlappingOtherStoreShift',
    );
    await rejectsWith(
      schedule('direct-b', '2027-03-01', ['12:15', '15:00']),
      'storeTravelTimeTooShort',
    );
    await client.exec('delete from attendance_store_travel');
    await rejectsWith(
      schedule('direct-b', '2027-03-01', ['14:00', '16:00']),
      'storeTravelTimeRequired',
    );
  });

  it('加盟店是不同雇主，不合併也看不到彼此的班', async () => {
    await schedule('direct-a', '2027-03-01', ['08:00', '16:30']);
    await schedule('franchise-a', '2027-03-01', ['17:00', '22:00']);

    expect(
      await shifts.otherStoreShifts(actorOf('franchise-a'), range),
    ).toEqual([]);
    expect(await shifts.otherStoreShifts(actorOf('direct-a'), range)).toEqual(
      [],
    );
  });

  it('同一個加盟主的兩間店以扣繳單位統編判斷，一樣合併', async () => {
    await client.exec(`
      insert into payroll_withholding_unit (organization_id, business_number, tax_office_code, tax_registration_number, name, address, agent_name, representative_name, contact_name, contact_phone, contact_email)
      select id, '12345678', 'A01', '123456789', id, id, id, id, id, '02', 'a@example.com'
      from organization where id like 'franchise-%';
      insert into attendance_store_travel (organization_id, other_organization_id, minutes)
      values ('franchise-a', 'franchise-b', 0);
    `);
    await schedule('franchise-a', '2027-03-01', ['08:00', '16:30']);

    await rejectsWith(
      schedule('franchise-b', '2027-03-01', ['17:00', '22:00']),
      'scheduledDailyHoursExceeded',
    );
  });

  it('外國學生每週 20 小時跟著本人，不同雇主也合計', async () => {
    await client.exec(`
      update attendance_employee set legal_status = 'foreignStudent',
        work_permits = '[{"from":"2026-01-01","to":"2027-12-31"}]'
    `);
    for (const day of ['01', '02'])
      await schedule('franchise-a', `2027-03-${day}`, ['08:00', '16:30']);

    await rejectsWith(
      schedule('direct-a', '2027-03-03', ['08:00', '13:30']),
      'studentWeeklyHoursExceeded',
    );
    await schedule('direct-a', '2027-03-03', ['08:00', '12:00']);
  });

  it('班表列出同雇主其他門市的班，歸到本店的員工', async () => {
    await schedule('direct-a', '2027-03-01', ['08:00', '12:00']);

    expect(
      await shifts.otherStoreShifts(actorOf('direct-b'), range),
    ).toMatchObject([
      {
        employeeId: 'amy-direct-b',
        employeeName: 'Amy',
        organizationName: 'direct-a',
      },
    ]);
  });

  it('交通時間由兩間店共用，兩邊都留下異動紀錄', async () => {
    await client.exec('delete from attendance_store_travel');
    expect(await employees.storeTravels(actorOf('direct-b'))).toEqual([
      {
        organizationId: 'direct-a',
        organizationName: 'direct-a',
        minutes: null,
      },
    ]);

    await employees.saveStoreTravel(actorOf('direct-b'), {
      organizationId: 'direct-a',
      minutes: 25,
    });

    expect(await employees.storeTravels(actorOf('direct-a'))).toMatchObject([
      { organizationId: 'direct-b', minutes: 25 },
    ]);
    expect(
      (
        await client.query(
          `select organization_id from attendance_audit where action = 'settings.update' order by 1`,
        )
      ).rows,
    ).toEqual([
      { organization_id: 'direct-a' },
      { organization_id: 'direct-b' },
    ]);
    await expect(
      employees.saveStoreTravel(actorOf('direct-a'), {
        organizationId: 'franchise-a',
        minutes: 25,
      }),
    ).rejects.toMatchObject({ response: { code: 'storeTravelNotFound' } });
  });
});
