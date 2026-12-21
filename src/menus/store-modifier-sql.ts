import { and, eq, isNotNull, sql, type SQL } from 'drizzle-orm';

import { menu, modifier } from '../db/schema/menus.js';

// 訂單快照的選項 id 是目錄 id，食譜掛在本店覆寫列上：
// 列出本店覆寫列與它的目錄選項 id，讓原生 SQL 以 catalog_modifier_id 換成覆寫列 id
export const storeModifiersSql = (organizationId: string): SQL => sql`
  SELECT ${modifier.id} AS id, ${modifier.catalogModifierId} AS catalog_modifier_id
  FROM ${modifier}
  JOIN ${menu} ON ${menu.id} = ${modifier.menuId}
  WHERE ${and(eq(menu.organizationId, organizationId), isNotNull(modifier.catalogModifierId))}
`;
