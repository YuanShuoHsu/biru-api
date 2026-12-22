import { sql, type SQL } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';

const REFERENCES_KEY = 'restore_references';

const organizationId = sql`r.organization_id`;
const organizationOfMenu = sql`(SELECT organization_id FROM menu WHERE id = r.menu_id)`;

export const SET_NULL_REFERENCES: Record<
  'kitchen_station' | 'supplier',
  { column: string; organizationIdByTable: Record<string, SQL> }
> = {
  kitchen_station: {
    column: 'kitchen_station_id',
    organizationIdByTable: {
      menu_item: organizationOfMenu,
      menu_section: organizationOfMenu,
      printer: organizationId,
    },
  },
  supplier: {
    column: 'supplier_id',
    organizationIdByTable: {
      // 點收先鎖採購單再鎖食材，這裡的順序要一致才不會死結
      purchase_order: organizationId,
      // 由來源食譜製成的食材不能有供應商
      ingredient: sql`CASE WHEN r.recipe_id IS NULL THEN r.organization_id END`,
      ingredient_price_history: sql`(SELECT organization_id FROM ingredient WHERE id = r.ingredient_id)`,
      inventory_receipt: organizationId,
    },
  },
};

type ReferencedTable = keyof typeof SET_NULL_REFERENCES;

const isReferencedTable = (table: string): table is ReferencedTable =>
  Object.hasOwn(SET_NULL_REFERENCES, table);

export const deleteRetainingReferences = async <T>(
  tx: Transaction,
  table: ReferencedTable,
  id: string,
  remove: () => Promise<T>,
): Promise<T> => {
  const { column, organizationIdByTable } = SET_NULL_REFERENCES[table];
  const references: Record<string, string[]> = {};

  // 不先鎖住，讀取後才被使用者解除的引用會在還原時被接回
  await tx.execute(
    sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} FOR UPDATE`,
  );
  for (const child of Object.keys(organizationIdByTable)) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM ${sql.identifier(child)}
      WHERE ${sql.identifier(column)} = ${id}
      ORDER BY id
      FOR NO KEY UPDATE
    `);
    references[child] = rows.map((row) => row.id);
  }

  const removed = await remove();

  await tx.execute(sql`
    UPDATE deleted_record
    SET data = data || ${JSON.stringify({ [REFERENCES_KEY]: references })}::jsonb
    WHERE deleted_at = LOCALTIMESTAMP
      AND table_name = ${table}
      AND record_id = ${id}
  `);

  return removed;
};

export const relinkReferences = async (
  tx: Transaction,
  parent: {
    tableName: string;
    recordId: string | null;
    data: Record<string, unknown>;
  },
): Promise<Record<string, string[]>> => {
  const relinked: Record<string, string[]> = {};
  const references = parent.data[REFERENCES_KEY];
  if (!references || !isReferencedTable(parent.tableName)) return relinked;

  const { column, organizationIdByTable } =
    SET_NULL_REFERENCES[parent.tableName];
  for (const [child, childOrganizationId] of Object.entries(
    organizationIdByTable,
  )) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      UPDATE ${sql.identifier(child)} r
      SET ${sql.identifier(column)} = ${parent.recordId}
      WHERE r.id IN (
          SELECT id FROM ${sql.identifier(child)}
          WHERE id IN (
            SELECT jsonb_array_elements_text(${JSON.stringify(references)}::jsonb -> ${child}::text)
          )
          ORDER BY id
          FOR NO KEY UPDATE
        )
        AND r.${sql.identifier(column)} IS NULL
        AND ${childOrganizationId} = ${parent.data.organization_id}
      RETURNING r.id
    `);
    relinked[child] = rows.map((row) => row.id);
  }

  return relinked;
};
