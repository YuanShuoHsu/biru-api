import { and, eq, isNull, ne, notExists, or, sql } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { attendanceEmployee } from '../db/schema/attendance.js';
import { member, team, teamMember } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export interface StoreStaff {
  userId: string;
  name: string;
  email: string;
  teamIds: string[];
}

export interface Reader {
  id: string;
  name: string;
  email: string;
}

// 平台管理員能打開任何門市但不在店裡工作，離職員工的帳號可能還留在門市，兩者都不該列入未讀名單
export const findStoreStaff = (
  db: DrizzleDB,
  organizationId: string,
): Promise<StoreStaff[]> =>
  db
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      teamIds: sql<
        string[]
      >`coalesce(array_agg(${team.id}) filter (where ${team.id} is not null), '{}')`,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(teamMember, eq(teamMember.userId, user.id))
    .leftJoin(
      team,
      and(
        eq(team.id, teamMember.teamId),
        eq(team.organizationId, member.organizationId),
      ),
    )
    .where(
      and(
        eq(member.organizationId, organizationId),
        or(isNull(user.role), ne(user.role, 'admin')),
        notBanned(new Date()),
        notExists(
          db
            .select({ id: attendanceEmployee.id })
            .from(attendanceEmployee)
            .where(
              and(
                eq(attendanceEmployee.organizationId, member.organizationId),
                eq(attendanceEmployee.userId, user.id),
                sql`${attendanceEmployee.terminatedAt} <= now()`,
              ),
            ),
        ),
      ),
    )
    .groupBy(user.id, user.name, user.email)
    .orderBy(user.name, user.email);
