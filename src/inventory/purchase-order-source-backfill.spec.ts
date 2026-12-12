import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';

import { createPGlite } from '../../test/pglite.js';

const backfill = readFileSync(
  './drizzle/0342_purchase_order_source.sql',
  'utf8',
)
  .split('--> statement-breakpoint')
  .find((statement) => statement.trim().startsWith('UPDATE'))!;

describe('purchase_order.source 從異動紀錄回填', () => {
  let client: PGlite;

  const addPurchaseOrder = (id: string, createdBy: string | null) =>
    client.query(
      `insert into purchase_order (id, organization_id, created_by) values ($1, 'org', $2)`,
      [id, createdBy],
    );

  const addAudit = (resourceId: string, action: string) =>
    client.query(
      `insert into audit_log (id, actor_name, actor_email, organization_id, resource, resource_id, action, changes)
       values (gen_random_uuid(), '店員', 'staff@example.com', 'org', 'purchaseOrder', $1, $2, '{}')`,
      [resourceId, action],
    );

  beforeAll(async () => {
    client = createPGlite();
    await migrate(drizzle(client, { schema }), {
      migrationsFolder: './drizzle',
    });

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, email_verified, created_at, updated_at)
       values ('staff', 'Staff', 'Staff', 'staff@example.com', true, now(), now());`,
    );

    await addPurchaseOrder('drafted', null);
    await addAudit('drafted', 'update');
    await addPurchaseOrder('creator-deleted', null);
    await addAudit('creator-deleted', 'create');
    await addPurchaseOrder('by-staff', 'staff');

    await client.exec(backfill);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('沒有建立者且沒有建立紀錄的採購單是自動產生的草稿，其餘維持手動', async () => {
    const { rows } = await client.query<{ id: string; source: string }>(
      `select id, source from purchase_order order by id`,
    );

    expect(rows).toEqual([
      { id: 'by-staff', source: 'manual' },
      { id: 'creator-deleted', source: 'manual' },
      { id: 'drafted', source: 'auto' },
    ]);
  });
});
