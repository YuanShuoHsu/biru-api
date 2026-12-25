import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { user } from './users.js';

export const gameRun = pgTable(
  'game_run',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at').notNull(),
    submittedAt: timestamp('submitted_at'),
    score: integer('score'),
    ...timestamps,
  },
  (table) => [
    check(
      'game_run_score_submitted',
      sql`(${table.score} IS NULL) = (${table.submittedAt} IS NULL)`,
    ),
    check('game_run_score_positive', sql`${table.score} > 0`),
    index('gameRun_submittedAt_idx').on(table.submittedAt),
    index('gameRun_userId_idx').on(table.userId),
  ],
).enableRLS();

export const gameRunRelations = relations(gameRun, ({ one }) => ({
  user: one(user, { fields: [gameRun.userId], references: [user.id] }),
}));
