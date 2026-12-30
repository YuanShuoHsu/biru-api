import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { AttendanceShiftsService } from './attendance-shifts.service.js';

const ORG = 'org';
const actor = { organizationId: ORG, userId: 'amy', role: 'owner' };

describe('AttendanceShiftsService.holidaySubstituteCandidates', () => {
  let client: PGlite;
  let service: AttendanceShiftsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceShiftsService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW'),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp', '${ORG}', 'amy', '2025-01-01'),
         ('other', '${ORG}', 'ben', '2025-01-01');`,
    );
    const shifts: [string, string, string, string?, string?][] = [
      ['beforeWeek', 'emp', '2025-12-28'],
      ['weekStart', 'emp', '2025-12-29'],
      ['restDay', 'emp', '2026-01-05', 'holiday'],
      ['cancelled', 'emp', '2026-01-06', 'workday', 'cancelled'],
      ['otherEmployee', 'other', '2026-01-07'],
      ['lastDay', 'emp', '2026-04-09'],
      ['afterWindow', 'emp', '2026-04-10'],
    ];
    for (const [
      id,
      employeeId,
      date,
      dayKind = 'workday',
      status = 'scheduled',
    ] of shifts)
      await client.query(
        `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind, status)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          ORG,
          employeeId,
          `${date}T09:00:00+08:00`,
          `${date}T17:00:00+08:00`,
          dayKind,
          status,
        ],
      );
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await client.close();
  });

  it('只列出該員工從假日那週週一起、到今天或假日較晚者加 90 天前的有效工作日班次', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-10T03:00:00Z'));

    const result = await service.holidaySubstituteCandidates(actor, {
      employeeId: 'emp',
      holidayDate: '2026-01-01',
    });

    expect(result.data.map(({ id }) => id)).toEqual(['weekStart', 'lastDay']);
    expect(result.searchUntil).toBe('2026-04-10');
  });

  it('假日在今天之後時，從假日起算 90 天', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-12-01T03:00:00Z'));

    const result = await service.holidaySubstituteCandidates(actor, {
      employeeId: 'emp',
      holidayDate: '2026-01-01',
    });

    expect(result.searchUntil).toBe('2026-04-01');
    expect(result.data.map(({ id }) => id)).toEqual(['weekStart']);
  });

  it('別店的員工只回空清單', async () => {
    const result = await service.holidaySubstituteCandidates(
      { ...actor, organizationId: 'elsewhere' },
      { employeeId: 'emp', holidayDate: '2026-01-01' },
    );

    expect(result.data).toEqual([]);
  });

  it('全店班表行事曆一次最多查 62 天', async () => {
    await expect(
      service.calendarShifts(actor, {
        from: '2000-01-01T00:00:00+08:00',
        to: '2099-12-31T00:00:00+08:00',
      }),
    ).rejects.toMatchObject({ response: { code: 'calendarRangeTooLong' } });
  });
});
