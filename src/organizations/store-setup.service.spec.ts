import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { StoreSetupService } from './store-setup.service.js';

const actor = { organizationId: 'new', userId: 'boss', role: 'owner' };

describe('StoreSetupService', () => {
  let client: PGlite;
  let service: StoreSetupService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new StoreSetupService(db as unknown as DrizzleDB);
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
        select id, id, id, now(), 'TW', '桃園市', '大園區', '中正東路一段' from unnest(array['old', 'new', 'empty']) id;
      insert into "user" (id, name, email, first_name) values ('boss', 'Boss', 'boss@example.com', 'Boss');
      insert into kitchen_station (id, organization_id, name, sort_order) values
        ('k1', 'old', '吧台', 0), ('k2', 'old', '廚房', 1), ('k3', 'new', '廚房', 5);
      insert into attendance_shift_type (id, organization_id, name, start_time, end_time) values
        ('s1', 'old', '早班', '07:30', '15:30'), ('s2', 'old', '晚班', '14:00', '22:00');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('複製工作站與班別並略過同名的，重送不會重複，來源門市不變', async () => {
    await expect(service.copyFrom(actor, 'old')).resolves.toEqual({
      kitchenStations: 1,
      shiftTypes: 2,
    });
    await expect(service.copyFrom(actor, 'old')).resolves.toEqual({
      kitchenStations: 0,
      shiftTypes: 0,
    });

    await expect(
      client.query(
        'select organization_id, name, sort_order from kitchen_station order by 1, 3',
      ),
    ).resolves.toMatchObject({
      rows: [
        { organization_id: 'new', name: '吧台', sort_order: 0 },
        { organization_id: 'new', name: '廚房', sort_order: 5 },
        { organization_id: 'old', name: '吧台', sort_order: 0 },
        { organization_id: 'old', name: '廚房', sort_order: 1 },
      ],
    });
    await expect(
      client.query(
        "select name, start_time, end_time from attendance_shift_type where organization_id = 'new' order by 2",
      ),
    ).resolves.toMatchObject({
      rows: [
        { name: '早班', start_time: '07:30', end_time: '15:30' },
        { name: '晚班', start_time: '14:00', end_time: '22:00' },
      ],
    });
  });

  it('複製的班別留下異動紀錄；來源沒有設定時什麼都不做', async () => {
    await expect(
      client.query(
        "select action, actor_id from attendance_audit where organization_id = 'new'",
      ),
    ).resolves.toMatchObject({
      rows: [
        { action: 'shiftType.create', actor_id: 'boss' },
        { action: 'shiftType.create', actor_id: 'boss' },
      ],
    });
    await expect(service.copyFrom(actor, 'empty')).resolves.toEqual({
      kitchenStations: 0,
      shiftTypes: 0,
    });
  });
});
