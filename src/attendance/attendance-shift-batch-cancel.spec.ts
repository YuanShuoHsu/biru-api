import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftCsvService } from './attendance-shift-csv.service.js';
import { AttendanceShiftsController } from './attendance-shifts.controller.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import { AttendanceStaffingService } from './attendance-staffing.service.js';
import { StaffBenefitsService } from './staff-benefits.service.js';

const actor: AttendanceActor = {
  organizationId: 'org',
  userId: 'owner',
  role: 'owner',
};

describe('AttendanceShiftsService.cancelShifts', () => {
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
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T00:00:00+08:00'));
    await client.exec(
      `truncate attendance_audit, attendance_event, attendance_shift, attendance_employee, statutory_holiday, member, organization, "user" cascade;
       insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', '別店', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into statutory_holiday (date, name) values ('2026-01-01', '開國紀念日');
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-owner', 'org', 'owner', 'owner', now()),
         ('m-amy', 'org', 'amy', 'member', now());
       insert into attendance_employee (id, organization_id, user_id, birth_date, hired_at) values
         ('emp', 'org', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00'),
         ('emp-other', 'other', 'amy', '1990-01-01', '2026-01-01T00:00:00+08:00');
       insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, day_kind) values
         ('a', 'org', 'emp', '2026-03-10T09:00:00+08:00', '2026-03-10T13:00:00+08:00', 'workday'),
         ('b', 'org', 'emp', '2026-03-11T09:00:00+08:00', '2026-03-11T13:00:00+08:00', 'workday'),
         ('c', 'org', 'emp', '2026-03-12T09:00:00+08:00', '2026-03-12T13:00:00+08:00', 'workday'),
         ('foreign', 'other', 'emp-other', '2026-03-10T09:00:00+08:00', '2026-03-10T13:00:00+08:00', 'workday');`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const statuses = async () =>
    Object.fromEntries(
      (
        await client.query<{ id: string; status: string }>(
          'select id, status from attendance_shift',
        )
      ).rows.map(({ id, status }) => [id, status]),
    );

  const audits = async () =>
    (
      await client.query(
        'select action, resource_id from attendance_audit order by resource_id',
      )
    ).rows;

  it('cancels every shift and records each one', async () => {
    await expect(service.cancelShifts(actor, ['a', 'b', 'c'])).resolves.toEqual(
      { succeeded: ['a', 'b', 'c'], skipped: [] },
    );

    expect(await statuses()).toEqual({
      a: 'cancelled',
      b: 'cancelled',
      c: 'cancelled',
      foreign: 'scheduled',
    });
    expect(await audits()).toEqual([
      { action: 'shift.cancel', resource_id: 'a' },
      { action: 'shift.cancel', resource_id: 'b' },
      { action: 'shift.cancel', resource_id: 'c' },
    ]);
  });

  it('skips a shift with punches and cancels the others', async () => {
    await client.exec(
      `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
         values ('event', 'org', 'emp', 'b', 'clockIn', '2026-03-11T09:00:00+08:00', 25, 121, 10, '127.0.0.1', 'event')`,
    );

    await expect(service.cancelShifts(actor, ['a', 'b', 'c'])).resolves.toEqual(
      {
        succeeded: ['a', 'c'],
        skipped: [
          { id: 'b', message: 'shiftHasRecords', reason: 'shiftHasRecords' },
        ],
      },
    );

    expect(await statuses()).toMatchObject({
      a: 'cancelled',
      b: 'scheduled',
      c: 'cancelled',
    });
    expect(await audits()).toEqual([
      { action: 'shift.cancel', resource_id: 'a' },
      { action: 'shift.cancel', resource_id: 'c' },
    ]);
  });

  it('counts an already cancelled shift as succeeded without recording it again', async () => {
    await service.cancelShift(actor, 'a', {});

    await expect(service.cancelShifts(actor, ['a', 'b'])).resolves.toEqual({
      succeeded: ['a', 'b'],
      skipped: [],
    });

    expect(await audits()).toEqual([
      { action: 'shift.cancel', resource_id: 'a' },
      { action: 'shift.cancel', resource_id: 'b' },
    ]);
  });

  it('rejects a shift of another store', async () => {
    await expect(
      service.cancelShifts(actor, ['foreign']),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(await statuses()).toMatchObject({ foreign: 'scheduled' });
    expect(await audits()).toEqual([]);
  });
});

describe('PATCH shifts/cancel', () => {
  let app: INestApplication<App>;
  const cancelShifts = vi.fn();
  const updateShift = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AttendanceShiftsController],
      providers: [
        { provide: AttendanceShiftCsvService, useValue: {} },
        {
          provide: AttendanceShiftsService,
          useValue: { cancelShifts, updateShift },
        },
        { provide: AttendanceStaffingService, useValue: {} },
        { provide: StaffBenefitsService, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, {
        memberRole: actor.role,
        organizationId: actor.organizationId,
        session: { user: { id: actor.userId } },
      });
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('is not handled as shifts/:id', async () => {
    const result = { succeeded: ['a', 'b'], skipped: [] };
    cancelShifts.mockResolvedValue(result);

    await request(app.getHttpServer())
      .patch('/organizations/biru/attendance/shifts/cancel')
      .send({ ids: ['a', 'b'] })
      .expect(200, result);

    expect(cancelShifts).toHaveBeenCalledWith(actor, ['a', 'b']);
    expect(updateShift).not.toHaveBeenCalled();
  });

  it('requires the same permission as cancelling one shift', () => {
    const rolesOf = (method: 'cancelShift' | 'cancelShifts') =>
      Reflect.getMetadata(
        ROLES_KEY,
        AttendanceShiftsController.prototype[method],
      ) as unknown;

    expect(rolesOf('cancelShifts')).toEqual({
      action: { shift: ['update'] },
      organizationParam: 'organizationSlug',
    });
    expect(rolesOf('cancelShifts')).toEqual(rolesOf('cancelShift'));
  });
});
