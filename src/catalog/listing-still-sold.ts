import { sql } from 'drizzle-orm';

import { menuItem, offer } from '../db/schema/menus.js';

// 上架列以最早的 offer 為準；沒有 offer 的視為仍在販售
export const listingStillSold = sql`(
  select ${offer.availability} from ${offer}
  where ${offer.menuItemId} = ${menuItem.id}
  order by ${offer.createdAt} asc, ${offer.id} asc
  limit 1
) is distinct from 'Discontinued'`;
