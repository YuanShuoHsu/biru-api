import { type SQL, sql } from 'drizzle-orm';

import { orderItem } from '../db/schema/orders.js';

// https://www.postgresql.org/docs/current/functions-json.html#FUNCTIONS-SQLJSON-PATH
export const ownCupItemSql: SQL = sql`(jsonb_path_exists(coalesce(${orderItem.modifiers}, '[]'), '$[*] ? (@.customerProvidedCup == true)') or jsonb_path_exists(coalesce(${orderItem.addOns}, '[]'), '$[*].modifiers[*] ? (@.customerProvidedCup == true)'))`;
