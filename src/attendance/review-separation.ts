import { type Column, type SQL, and, eq, or, sql } from 'drizzle-orm';

import { isAuthorized } from '../auth/permissions.js';
import { member } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import type { Transaction } from './attendance-audit.js';
import {
  type AttendanceErrorCode,
  forbiddenError,
} from './attendance-errors.js';

type ReviewPermission =
  | 'attendanceRequest'
  | 'leaveCase'
  | 'parentalChild'
  | 'parentalReturn'
  | 'payslip';

const REVIEW_PERMISSIONS: Record<ReviewPermission, Record<string, string[]>> = {
  attendanceRequest: { attendanceRequest: ['update'] },
  leaveCase: { leaveCase: ['create', 'update', 'delete'] },
  parentalChild: { parentalChild: ['create'] },
  parentalReturn: { parentalReturn: ['update'] },
  payslip: { payslip: ['update'] },
};

const holdsPermission = (roles: string, permission: ReviewPermission) =>
  roles
    .split(',')
    .some((role) => isAuthorized(role.trim(), REVIEW_PERMISSIONS[permission]));

export const reviewerUserIds = async (
  db: DrizzleDB | Transaction,
  organizationId: string,
  permission: ReviewPermission,
) =>
  (
    await db
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(eq(member.organizationId, organizationId))
  )
    .filter(({ role }) => holdsPermission(role, permission))
    .map(({ userId }) => userId);

const alternateReviewerExists = async (
  db: DrizzleDB | Transaction,
  organizationId: string,
  permission: ReviewPermission,
  excludedUserIds: string[],
) =>
  (await reviewerUserIds(db, organizationId, permission)).some(
    (userId) => !excludedUserIds.includes(userId),
  );

// 雙人覆核只在店裡確實有第二位有權限者時才強制；獨資店家沒有人能審，強制只會讓案件永遠卡住
export const assertIndependentReview = async (
  db: DrizzleDB | Transaction,
  actor: AttendanceActor,
  permission: ReviewPermission,
  involvedUserIds: string[],
  code: AttendanceErrorCode = 'cannotReviewSelf',
) => {
  if (!involvedUserIds.includes(actor.userId)) return;
  if (
    await alternateReviewerExists(db, actor.organizationId, permission, [
      ...new Set([actor.userId, ...involvedUserIds]),
    ])
  )
    throw forbiddenError(code);
};

// 與 assertIndependentReview 相同的規則，給清單與待審件數用；當事人最多兩位，所以其他有權限的人有兩位以上時一定還有人能審
export const independentReviewSql = (
  actorUserId: string,
  reviewers: string[],
  involvedUserIds: Column[],
): SQL<boolean> => {
  const others = reviewers.filter((userId) => userId !== actorUserId);
  if (!others.length) return sql<boolean>`true`;

  const uninvolved = and(
    ...involvedUserIds.map(
      (userId) => sql`${userId} IS DISTINCT FROM ${actorUserId}`,
    ),
  );
  const allowed =
    others.length === 1
      ? or(uninvolved, ...involvedUserIds.map((id) => eq(id, others[0])))
      : uninvolved;
  return sql<boolean>`COALESCE(${allowed}, false)`;
};

export const selfReviewAllowance = async (
  db: DrizzleDB | Transaction,
  actor: AttendanceActor,
) => {
  const entries = await Promise.all(
    (Object.keys(REVIEW_PERMISSIONS) as ReviewPermission[]).map(
      async (permission) =>
        [
          permission,
          !(await alternateReviewerExists(
            db,
            actor.organizationId,
            permission,
            [actor.userId],
          )),
        ] as const,
    ),
  );
  return Object.fromEntries(entries) as Record<ReviewPermission, boolean>;
};
