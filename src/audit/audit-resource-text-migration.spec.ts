import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import { auditResources } from '../db/schema/audit.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0443_audit_resource_text';

const selectLogs = `select id, resource::text as resource, resource_id, action, changes, created_at from audit_log order by id`;

describe(`${MIGRATION}：異動紀錄的資源改存文字`, () => {
  let client: PGlite;
  let before: string;
  let logs: unknown[];

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await client.exec(`
      insert into audit_log (id, actor_name, actor_email, resource, resource_id, action, changes)
        select value::text, '店員', 'staff@example.com', value, 'id-' || value, 'update', '{"name":{"before":"舊","after":"新"}}'
        from unnest(enum_range(null::audit_resource)) value;
    `);
    logs = (await client.query(selectLogs)).rows;

    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('每一種資源的既有紀錄都原樣保留，程式的清單也都認得', async () => {
    const { rows } = await client.query<{ resource: string }>(selectLogs);

    expect(rows).toEqual(logs);
    expect(auditResources).toEqual(
      expect.arrayContaining(rows.map(({ resource }) => resource)),
    );
  });

  it('資料庫不再限制資源的種類，新增種類不需要 migration', async () => {
    await client.query(
      `insert into audit_log (id, actor_name, actor_email, resource, resource_id, action, changes)
       values ('new', '店員', 'staff@example.com', 'futureResource', 'future-1', 'create', '{}')`,
    );

    const { rows } = await client.query(
      `select resource from audit_log where id = 'new'`,
    );
    expect(rows).toEqual([{ resource: 'futureResource' }]);
  });
});
