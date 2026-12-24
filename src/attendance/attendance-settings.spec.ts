import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { AttendanceEmployeesService } from './attendance-employees.service.js';

const owner = { organizationId: 'store', userId: 'owner', role: 'owner' };

const values = {
  latitude: 25.06,
  longitude: 121.2,
  radiusMeters: 100,
  allowedIps: ['203.0.113.7'],
  graceMinutes: 0,
  overtimeExtensionPeriods: [],
  paydayNextMonth: true,
};

describe('AttendanceEmployeesService.saveSettings', () => {
  let client: PGlite;
  let service: AttendanceEmployeesService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceEmployeesService(db as unknown as DrizzleDB);
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('store', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email) values ('owner', 'Owner', 'Owner', 'owner@example.com')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('設定在開啟後被別人改過時拒絕儲存，保留別人的內容', async () => {
    const first = await service.saveSettings(owner, {
      ...values,
      expectedUpdatedAt: null,
    });
    await expect(
      service.saveSettings(owner, { ...values, expectedUpdatedAt: null }),
    ).rejects.toThrow('attendanceSettingsModified');

    const openedAt = first.updatedAt.toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.saveSettings(owner, {
      ...values,
      graceMinutes: 10,
      expectedUpdatedAt: openedAt,
    });
    await expect(
      service.saveSettings(owner, {
        ...values,
        payday: 5,
        expectedUpdatedAt: openedAt,
      }),
    ).rejects.toThrow('attendanceSettingsModified');

    await expect(service.settings(owner)).resolves.toMatchObject({
      graceMinutes: 10,
      payday: null,
    });
  });

  it('沒帶 expectedUpdatedAt 時照常儲存', async () => {
    await expect(
      service.saveSettings(owner, { ...values, payday: 10 }),
    ).resolves.toMatchObject({ payday: 10 });
  });
});
