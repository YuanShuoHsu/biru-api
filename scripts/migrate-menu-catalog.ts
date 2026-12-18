import { sql } from 'drizzle-orm';

import { db } from '../src/db/index.js';

import {
  CATALOG_COPIES,
  FIRST_OFFER,
  ID_CONFLICT,
  migrateStore,
} from './menu-catalog-migration.js';

const apply = process.argv.includes('--apply');

async function list(query: string) {
  const { rows } = await db.execute<{ id: string }>(sql.raw(query));
  return rows.map((row) => row.id);
}

function printIds(label: string, ids: string[]) {
  if (ids.length > 0) console.log(`${label}: ${ids.join(', ')}`);
}

async function main() {
  const { rows: nameColumn } = await db.execute<{ is_nullable: string }>(sql`
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'menu_item' AND column_name = 'name'`);
  if (nameColumn[0]?.is_nullable !== 'NO') {
    throw new Error(
      'Refusing to migrate: menu_item.name is nullable, so the old menu tables are no longer a reliable source.',
    );
  }

  const { rows: stores } = await db.execute<{
    menuId: string;
    organizationId: string;
    slug: string;
  }>(sql`
    SELECT m.id AS "menuId", m.organization_id AS "organizationId", o.slug
    FROM menu m JOIN organization o ON o.id = m.organization_id
    WHERE EXISTS (SELECT 1 FROM menu_section WHERE menu_id = m.id)
       OR EXISTS (SELECT 1 FROM menu_item WHERE menu_id = m.id)
    ORDER BY m.created_at, m.id`);
  const { rows: migrated } = await db.execute<{
    menuId: string;
    exclusive: boolean;
  }>(sql`
    SELECT menu_id AS "menuId", bool_or(owner_organization_id IS NOT NULL) AS exclusive
    FROM (
      SELECT s.menu_id, c.owner_organization_id FROM catalog_section c JOIN menu_section s ON s.id = c.id
      UNION ALL
      SELECT s.menu_id, c.owner_organization_id FROM catalog_item c JOIN menu_item s ON s.id = c.id
      UNION ALL
      SELECT s.menu_id, c.owner_organization_id FROM catalog_modifier_group c JOIN modifier_group s ON s.id = c.id
    ) migrated
    GROUP BY menu_id`);
  console.log(`${stores.length} stores with menu content`);

  for (const store of stores) {
    const exclusive =
      migrated.find((row) => row.menuId === store.menuId)?.exclusive ??
      (stores.length > 1 || migrated.length > 0);
    console.log(
      `${store.slug} (${store.organizationId}): ${exclusive ? 'store-exclusive' : 'brand'} items`,
    );
    await db.transaction(
      (tx) =>
        migrateStore(
          tx,
          store.menuId,
          exclusive ? store.organizationId : null,
          { apply },
        ),
      {
        isolationLevel: 'repeatable read',
        accessMode: apply ? 'read write' : 'read only',
      },
    );
  }

  if (!apply) {
    for (const copy of CATALOG_COPIES) {
      printIds(
        `${copy.catalog} without a ${copy.source} row`,
        await list(
          `SELECT id FROM ${copy.catalog} c WHERE NOT EXISTS (SELECT 1 FROM ${copy.source} s WHERE ${(copy.conflict ?? ID_CONFLICT).match}) ORDER BY id`,
        ),
      );
    }
    printIds(
      'menu_item with more than one offer',
      await list(
        'SELECT menu_item_id AS id FROM offer WHERE menu_item_id IS NOT NULL GROUP BY menu_item_id HAVING count(*) > 1 ORDER BY 1',
      ),
    );
    printIds(
      'catalog_item whose price differs from its first offer',
      await list(
        `SELECT c.id FROM catalog_item c JOIN menu_item s ON s.id = c.id ${FIRST_OFFER}
        WHERE c.suggested_price IS DISTINCT FROM o.price
          OR c.price_specification IS DISTINCT FROM o.price_specification
        ORDER BY c.id`,
      ),
    );
    printIds(
      'stores with only modifier groups, not migrated',
      await list(
        `SELECT o.slug AS id FROM menu m JOIN organization o ON o.id = m.organization_id
        WHERE EXISTS (SELECT 1 FROM modifier_group WHERE menu_id = m.id)
          AND NOT EXISTS (SELECT 1 FROM menu_section WHERE menu_id = m.id)
          AND NOT EXISTS (SELECT 1 FROM menu_item WHERE menu_id = m.id)
        ORDER BY 1`,
      ),
    );
    printIds(
      'offer with menu_section_id',
      await list(
        'SELECT id FROM offer WHERE menu_section_id IS NOT NULL ORDER BY id',
      ),
    );
  }

  console.log(apply ? 'Done.' : 'Dry run; pass --apply to migrate.');
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
