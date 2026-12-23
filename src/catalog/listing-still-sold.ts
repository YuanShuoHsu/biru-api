import { sql } from 'drizzle-orm';

import { menuItem, offer } from '../db/schema/menus.js';

// 門市上架列第一筆 offer 的供應狀態；沒有 offer 或狀態是空值都算上架中，跟點餐菜單的讀法一致
export const listingStillSold = sql`(
  select ${offer.availability} from ${offer}
  where ${offer.menuItemId} = ${menuItem.id}
  order by ${offer.createdAt} asc, ${offer.id} asc
  limit 1
) is distinct from 'Discontinued'`;
