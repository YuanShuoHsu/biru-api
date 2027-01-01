import { rmSync } from 'node:fs';

import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';

describe('0463 補上育兒假並更新假別（PGlite）', () => {
  const before = migrationsBefore('0463_leave_rules_2027');
  const client = createEmptyPGlite();
  const db = drizzle(client);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('每個組織補一筆育兒假，改留停名稱，清掉流產假低於法定的給薪比例', async () => {
    await migrate(db, { migrationsFolder: before });
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('empty', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '中壢區', '青埔路');
      insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent) values
        ('parental', 'org', '育嬰留職停薪', 'parental', null),
        ('miscarriage5', 'org', '流產假（妊娠未滿 2 個月）', 'miscarriage5', 50),
        ('sick', 'org', '普通傷病假', 'sick', 80);
    `);
    await migrate(db, { migrationsFolder: './drizzle' });

    const { rows } = await client.query(
      `select organization_id, statutory_kind, name, paid_percent from attendance_leave_type order by organization_id, statutory_kind`,
    );
    expect(rows).toEqual(
      [
        ['empty', 'childcare', '育兒假', null],
        ['org', 'childcare', '育兒假', null],
        ['org', 'miscarriage5', '流產假（妊娠未滿 2 個月）', null],
        ['org', 'parental', '育兒留職停薪', null],
        ['org', 'sick', '普通傷病假', 80],
      ].map(([organization_id, statutory_kind, name, paid_percent]) => ({
        name,
        organization_id,
        paid_percent,
        statutory_kind,
      })),
    );
  }, 60_000);
});
