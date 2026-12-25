import { index, pgTable, text } from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { user } from './users.js';

export const newCustomerIdentity = pgTable(
  'new_customer_identity',
  {
    identityHash: text('identity_hash').primaryKey(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (table) => [
    index('newCustomerIdentity_createdAt_idx').on(table.createdAt),
    index('newCustomerIdentity_userId_idx').on(table.userId),
  ],
).enableRLS();
