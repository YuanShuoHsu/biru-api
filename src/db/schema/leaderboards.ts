import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';
import { user } from './users.js';

export const leaderboardBoardEnum = pgEnum('leaderboard_board', [
  'spending',
  'visits',
  'game',
]);
export type LeaderboardBoard = (typeof leaderboardBoardEnum.enumValues)[number];

// 遊戲分數由瀏覽器回報，無法完全防偽，不發獎勵
export const REWARD_BOARDS = [
  'spending',
  'visits',
] as const satisfies readonly LeaderboardBoard[];
export type RewardBoard = (typeof REWARD_BOARDS)[number];

export const leaderboardSettlement = pgTable(
  'leaderboard_settlement',
  {
    id: text('id').primaryKey(),
    board: leaderboardBoardEnum('board').notNull(),
    // null＝全品牌
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    period: text('period').notNull(),
    ...timestamps,
  },
  (table) => [
    check(
      'leaderboard_settlement_period_month',
      sql`${table.period} ~ '^\\d{4}-(0[1-9]|1[0-2])$'`,
    ),
    uniqueIndex('leaderboardSettlement_period_board_organizationId_idx').on(
      table.period,
      table.board,
      sql`COALESCE(${table.organizationId}, '')`,
    ),
  ],
).enableRLS();

export const leaderboardSnapshot = pgTable(
  'leaderboard_snapshot',
  {
    id: text('id').primaryKey(),
    rank: integer('rank').notNull(),
    settlementId: text('settlement_id')
      .notNull()
      .references(() => leaderboardSettlement.id, { onDelete: 'cascade' }),
    // null＝會員已刪除帳號，名次保留
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    value: numeric('value', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }).notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('leaderboardSnapshot_settlementId_userId_idx').on(
      table.settlementId,
      table.userId,
    ),
    index('leaderboardSnapshot_userId_idx').on(table.userId),
  ],
).enableRLS();

export const leaderboardSettlementRelations = relations(
  leaderboardSettlement,
  ({ many, one }) => ({
    organization: one(organization, {
      fields: [leaderboardSettlement.organizationId],
      references: [organization.id],
    }),
    snapshots: many(leaderboardSnapshot),
  }),
);

export const leaderboardSnapshotRelations = relations(
  leaderboardSnapshot,
  ({ one }) => ({
    settlement: one(leaderboardSettlement, {
      fields: [leaderboardSnapshot.settlementId],
      references: [leaderboardSettlement.id],
    }),
    user: one(user, {
      fields: [leaderboardSnapshot.userId],
      references: [user.id],
    }),
  }),
);
