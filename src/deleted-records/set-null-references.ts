import { sql, type SQL } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';

const REFERENCES_KEY = 'restore_references';

const organizationId = sql`r.organization_id`;
const organizationOfMenu = sql`(SELECT organization_id FROM menu WHERE id = r.menu_id)`;

const ownOrganizationId = (data: Record<string, unknown>) =>
  sql`${data.organization_id}`;

export const SET_NULL_REFERENCES: Record<
  'kitchen_station' | 'menu_item' | 'supplier' | 'supplier_bill',
  {
    column: string;
    columnByTable?: Record<string, string>;
    parentOrganizationId: (data: Record<string, unknown>) => SQL;
    organizationIdByTable: Record<string, SQL>;
  }
> = {
  kitchen_station: {
    column: 'kitchen_station_id',
    parentOrganizationId: ownOrganizationId,
    organizationIdByTable: {
      menu_item: organizationOfMenu,
      menu_section: organizationOfMenu,
      printer: organizationId,
    },
  },
  menu_item: {
    column: 'menu_item_id',
    columnByTable: { inventory_transaction: 'waste_menu_item_id' },
    parentOrganizationId: ({ menu_id }) =>
      sql`(SELECT organization_id FROM menu WHERE id = ${menu_id})`,
    organizationIdByTable: {
      inventory_transaction: organizationId,
      // 食譜只能綁品項、選項、自製食材或外帶包材其中一種
      recipe: sql`CASE
        WHEN r.modifier_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM ingredient WHERE recipe_id = r.id)
          AND NOT EXISTS (SELECT 1 FROM takeaway_packaging WHERE recipe_id = r.id)
        THEN r.organization_id
      END`,
    },
  },
  supplier: {
    column: 'supplier_id',
    parentOrganizationId: ownOrganizationId,
    organizationIdByTable: {
      // 點收先鎖採購單再鎖食材，這裡的順序要一致才不會死結
      purchase_order: organizationId,
      // 由來源食譜製成的食材不能有供應商
      ingredient: sql`CASE WHEN r.recipe_id IS NULL THEN r.organization_id END`,
      ingredient_price_history: sql`(SELECT organization_id FROM ingredient WHERE id = r.ingredient_id)`,
      inventory_receipt: organizationId,
    },
  },
  supplier_bill: {
    column: 'supplier_bill_id',
    parentOrganizationId: ownOrganizationId,
    organizationIdByTable: {
      inventory_receipt: organizationId,
    },
  },
};

type ReferencedTable = keyof typeof SET_NULL_REFERENCES;

export const referencingColumn = (parent: ReferencedTable, child: string) =>
  SET_NULL_REFERENCES[parent].columnByTable?.[child] ??
  SET_NULL_REFERENCES[parent].column;

const isReferencedTable = (table: string): table is ReferencedTable =>
  Object.hasOwn(SET_NULL_REFERENCES, table);

export const deleteRetainingReferences = async <T>(
  tx: Transaction,
  table: ReferencedTable,
  id: string,
  remove: () => Promise<T>,
): Promise<T> => {
  const { organizationIdByTable } = SET_NULL_REFERENCES[table];
  const references: Record<string, string[]> = {};

  // 不先鎖住，讀取後才被使用者解除的引用會在還原時被接回
  await tx.execute(
    sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} FOR UPDATE`,
  );
  for (const child of Object.keys(organizationIdByTable)) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM ${sql.identifier(child)}
      WHERE ${sql.identifier(referencingColumn(table, child))} = ${id}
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

  const { organizationIdByTable, parentOrganizationId } =
    SET_NULL_REFERENCES[parent.tableName];
  for (const [child, childOrganizationId] of Object.entries(
    organizationIdByTable,
  )) {
    const column = referencingColumn(parent.tableName, child);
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
        AND ${childOrganizationId} = ${parentOrganizationId(parent.data)}
      RETURNING r.id
    `);
    relinked[child] = rows.map((row) => row.id);
  }

  return relinked;
};
