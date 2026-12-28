// https://better-auth.com/docs/concepts/hooks

import { Logger } from '@nestjs/common';
import { BASE_ERROR_CODES, type GenericEndpointContext } from 'better-auth';

import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from 'better-auth/api';
import { TWO_FACTOR_ERROR_CODES } from 'better-auth/plugins';
import { and, eq } from 'drizzle-orm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { v4 as uuidv4 } from 'uuid';

import { diffAuditRows, type AuditRow } from '../common/utils/audit-diff.js';
import {
  AUDIT_IGNORED_COLUMNS,
  resolveChangeLabels,
} from '../common/utils/audit-resources.js';
import * as schema from '../db/schema/index.js';
import type { LoginMethod } from '../db/schema/users.js';
import { forgetDeletedUser } from '../deleted-records/forget-user.js';
import {
  latestDeletedRecordId,
  mergePreDeletedChildren,
  type DeletionParent,
} from '../deleted-records/request-batch.js';
import { authDb, runInAuthSavepoint } from './auth-transaction.js';
import {
  assertOrganizationOpen,
  ORGANIZATION_WRITE_PATHS,
} from './closure-guards.js';
import { assertUserDeletable } from './deletion-guards.js';
import type { LocalizeAuthError } from './i18n.js';
import { LINE_PROVIDER_ID } from './line-login.js';
import { hasTwoFactorSession } from './login-method.js';
import { assertKeepsOwner, assertMayManageMember } from './owner-guards.js';
import { removeRevokedPlatformAdminMemberships } from './platform-admin-members.js';
import { rememberSignInLanguage } from './sign-up-language.js';
import { assertNameLength } from './user-fields.js';

import type {
  AuditAction,
  AuditChanges,
  AuditResource,
} from '../db/schema/audit.js';
import type { NameModerationService } from '../users/name-moderation.service.js';

const logger = new Logger('AuthAudit');

type AuditedTable =
  | typeof schema.invitation
  | typeof schema.member
  | typeof schema.organization
  | typeof schema.team
  | typeof schema.user;

const TABLES = {
  invitation: schema.invitation,
  member: schema.member,
  organization: schema.organization,
  team: schema.team,
  user: schema.user,
} satisfies Partial<Record<AuditResource, AuditedTable>>;

type AuditedResource = keyof typeof TABLES;

// 成員角色與平台角色、邀請狀態與其他狀態的值會撞名（admin、pending），換成專屬欄位名讓前端各自翻譯
const RENAMED_FIELDS: Partial<Record<AuditedResource, Record<string, string>>> =
  {
    invitation: { role: 'memberRole', status: 'invitationStatus' },
    member: { role: 'memberRole' },
  };

type Target = { resource: AuditedResource; id: string };

type Event = {
  target: Target;
  before?: AuditRow;
  changes?: AuditChanges;
  fields?: string[];
};

type Body = Record<string, unknown>;

const asString = (value: unknown) =>
  typeof value === 'string' ? value : undefined;

export const asCoercedId = (value: unknown): string | undefined =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' ||
        typeof value === 'boolean' ||
        typeof value === 'bigint'
      ? String(value)
      : Array.isArray(value)
        ? value.map(asCoercedId).join(',')
        : undefined;

const asRow = (value: unknown): AuditRow | undefined =>
  typeof value === 'object' && value !== null ? (value as AuditRow) : undefined;

const toTarget =
  (resource: AuditedResource) =>
  (id: unknown): Target | undefined => {
    const value = asString(id);

    return value ? { resource, id: value } : undefined;
  };

const userTarget = (id: unknown) => toTarget('user')(asCoercedId(id));
const invitationTarget = toTarget('invitation');

const BEFORE_TARGETS: Record<string, (body: Body) => Target | undefined> = {
  '/admin/ban-user': ({ userId }) => userTarget(userId),
  '/admin/remove-user': ({ userId }) => userTarget(userId),
  '/admin/set-role': ({ userId }) => userTarget(userId),
  '/admin/unban-user': ({ userId }) => userTarget(userId),
  '/admin/update-user': ({ userId }) => userTarget(userId),
  '/organization/accept-invitation': ({ invitationId }) =>
    invitationTarget(invitationId),
  '/organization/cancel-invitation': ({ invitationId }) =>
    invitationTarget(invitationId),
  '/organization/delete': ({ organizationId }) =>
    toTarget('organization')(organizationId),
  '/organization/reject-invitation': ({ invitationId }) =>
    invitationTarget(invitationId),
  '/organization/remove-team': ({ teamId }) => toTarget('team')(teamId),
  '/organization/update-member-role': ({ memberId }) =>
    toTarget('member')(memberId),
  '/organization/update-team': ({ teamId }) => toTarget('team')(teamId),
};

const findRow = async ({ resource, id }: Target) => {
  const table = TABLES[resource];
  const [row]: AuditRow[] = await authDb()
    .select()
    .from(table)
    .where(eq(table.id, id));

  return row;
};

const toEvents = (
  path: string,
  body: Body,
  returned: AuditRow,
  before: AuditRow | undefined,
): Event[] => {
  const beforeTarget = BEFORE_TARGETS[path]?.(body);
  if (beforeTarget) {
    const events: Event[] = [{ target: beforeTarget, before }];

    if (path === '/organization/accept-invitation') {
      const accepted = asRow(returned.member);
      const id = asString(accepted?.id);
      if (id) events.push({ target: { resource: 'member', id } });
    }

    return events;
  }

  switch (path) {
    case '/admin/create-user': {
      const id = asString(asRow(returned.user)?.id);

      return id ? [{ target: { resource: 'user', id } }] : [];
    }
    case '/admin/impersonate-user': {
      const session = asRow(returned.session);
      const id = asString(session?.userId);

      return id
        ? [
            {
              target: { resource: 'user', id },
              changes: {
                impersonatedBy: {
                  before: null,
                  after: session?.impersonatedBy ?? null,
                },
              },
            },
          ]
        : [];
    }
    case '/admin/set-user-password': {
      const id = asCoercedId(body.userId);

      return id
        ? [
            {
              target: { resource: 'user', id },
              changes: { passwordReset: { before: false, after: true } },
            },
          ]
        : [];
    }
    case '/admin/revoke-user-session':
    case '/admin/revoke-user-sessions': {
      const id = asString(before?.userId);
      const count = before?.count;

      return id && typeof count === 'number' && count > 0
        ? [
            {
              target: { resource: 'user', id },
              changes: { revokedSessions: { before: null, after: count } },
            },
          ]
        : [];
    }
    case '/update-user': {
      const id = asString(before?.id);

      return id
        ? [{ target: { resource: 'user', id }, before, fields: ['image'] }]
        : [];
    }
    case '/organization/add-team-member': {
      const id = asString(returned.teamId);

      return id
        ? [
            {
              target: { resource: 'team', id },
              changes: {
                member: { before: null, after: returned.userId ?? null },
              },
            },
          ]
        : [];
    }
    case '/organization/create-team': {
      const id = asString(returned.id);

      return id ? [{ target: { resource: 'team', id } }] : [];
    }
    case '/organization/remove-team-member': {
      const id = asString(body.teamId);

      return id
        ? [
            {
              target: { resource: 'team', id },
              changes: {
                member: {
                  before: asCoercedId(body.userId) ?? null,
                  after: null,
                },
              },
            },
          ]
        : [];
    }
    case '/organization/create': {
      const id = asString(returned.id);

      return id ? [{ target: { resource: 'organization', id } }] : [];
    }
    case '/organization/invite-member': {
      const id = asString(returned.id);

      return id ? [{ target: { resource: 'invitation', id } }] : [];
    }
    case '/organization/leave': {
      const id = asString(returned.id);

      return id
        ? [{ target: { resource: 'member', id }, before: returned }]
        : [];
    }
    case '/organization/remove-member': {
      const removed = asRow(returned.member);
      const id = asString(removed?.id);

      return id
        ? [{ target: { resource: 'member', id }, before: removed }]
        : [];
    }
    default:
      return [];
  }
};

const renameFields = (
  resource: AuditedResource,
  changes: AuditChanges,
): AuditChanges => {
  const renamed = RENAMED_FIELDS[resource];
  if (!renamed) return changes;

  return Object.fromEntries(
    Object.entries(changes).map(([field, change]) => [
      renamed[field] ?? field,
      change,
    ]),
  );
};

const getLabel = async (resource: AuditedResource, row: AuditRow) => {
  switch (resource) {
    case 'invitation':
      return asString(row.email) ?? null;
    case 'member': {
      const userId = asString(row.userId);
      if (!userId) return null;

      const [owner] = await authDb()
        .select({ name: schema.user.name })
        .from(schema.user)
        .where(eq(schema.user.id, userId));

      return owner?.name ?? null;
    }
    default:
      return asString(row.name) ?? null;
  }
};

export const writeAuditEvent = async (
  actor: { id: string; name: string; email: string },
  { target, before, changes: explicitChanges, fields }: Event,
) => {
  const after = await findRow(target);
  const row = after ?? before;
  if (!row) return;

  const diffed =
    explicitChanges ??
    diffAuditRows(before, after, AUDIT_IGNORED_COLUMNS[target.resource]);
  const changes = fields
    ? Object.fromEntries(
        Object.entries(diffed).filter(([field]) => fields.includes(field)),
      )
    : diffed;
  if (!Object.keys(changes).length) return;

  const action: AuditAction = explicitChanges
    ? 'update'
    : !before
      ? 'create'
      : !after
        ? 'delete'
        : 'update';

  // 組織刪除後以 organizationId 串接的紀錄會被 cascade 掉，刪除本身要記在平台層
  const organizationId =
    target.resource === 'organization'
      ? action === 'delete'
        ? null
        : target.id
      : target.resource === 'user'
        ? null
        : (asString(row.organizationId) ?? null);

  const database = authDb();
  const [changeLabels] = await resolveChangeLabels(database, [
    { scope: target.resource, changes },
  ]);

  await database.insert(schema.auditLog).values({
    id: uuidv4(),
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    organizationId,
    resource: target.resource,
    resourceId: target.id,
    resourceLabel: await getLabel(target.resource, row),
    ancestorIds: [],
    action,
    changes: renameFields(target.resource, changes),
    changeLabels,
  });
};

const MANAGED_MEMBERS: Record<
  string,
  (body: Body) => { memberIdOrEmail?: string; userId?: string }
> = {
  '/organization/remove-member': ({ memberIdOrEmail }) => ({
    memberIdOrEmail: asString(memberIdOrEmail),
  }),
  '/organization/update-member-role': ({ memberId }) => ({
    memberIdOrEmail: asString(memberId),
  }),
  '/organization/remove-team-member': ({ userId }) => ({
    userId: asCoercedId(userId),
  }),
};

const SELF_DELETE_PATHS = new Set(['/delete-user', '/delete-user/callback']);

const PLATFORM_ROLE_PATHS = new Set(['/admin/set-role', '/admin/update-user']);

const REQUESTED_ROLES: Record<string, (body: Body) => unknown> = {
  '/admin/create-user': ({ role, data }) => role ?? asRow(data)?.role,
  '/admin/set-role': ({ role }) => role,
  '/admin/update-user': ({ data }) => asRow(data)?.role,
};

const requestsManyRoles = (requested: unknown) => {
  const roles = Array.isArray(requested) ? requested : [requested];

  return (
    roles.length > 1 ||
    roles.some((role) => typeof role === 'string' && role.includes(','))
  );
};

// 新增通行金鑰（generate-register-options、verify-registration）已由 plugin 要求近期登入
const FRESH_SESSION_PATHS = new Set(['/passkey/delete-passkey']);

// https://better-auth.com/docs/concepts/session-management#session-freshness
const assertFreshSession = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx(ctx);
  if (!session) return;

  const { freshAge } = ctx.context.sessionConfig;
  if (
    freshAge !== 0 &&
    Date.now() - new Date(session.session.createdAt).getTime() >=
      freshAge * 1000
  )
    throw APIError.from('FORBIDDEN', BASE_ERROR_CODES.SESSION_NOT_FRESH);
};

// 用 Google 或 Email 驗證登入的 session 新增通行金鑰後，就能以通行金鑰登入而不必通過兩步驟驗證
const PASSKEY_REGISTER_PATHS = new Set([
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
]);

const assertPasskeyRegistrable = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx<
    { twoFactorEnabled?: boolean | null },
    { loginMethod?: LoginMethod | null; impersonatedBy?: string | null }
  >(ctx);
  if (session?.session.impersonatedBy)
    throw new APIError('FORBIDDEN', {
      message: 'A passkey cannot be added while impersonating',
      code: 'IMPERSONATED_SESSION_CANNOT_ADD_PASSKEY',
    });
  if (session?.user.twoFactorEnabled && !hasTwoFactorSession(session))
    throw new APIError('FORBIDDEN', {
      message: 'Sign in again with two-step verification to add a passkey',
      code: 'PASSKEY_REQUIRES_TWO_FACTOR_SIGN_IN',
    });
};

// https://better-auth.com/docs/plugins/admin
// https://better-auth.com/docs/plugins/organization
// 平台管理員與門市成員在後台用到的 plugin 端點也要先通過兩步驟驗證；只放行唯讀查詢與本人的加入、離開流程
const TWO_FACTOR_EXEMPT_PATHS = new Set([
  '/admin/stop-impersonating',
  '/organization/accept-invitation',
  '/organization/get-active-member',
  '/organization/get-active-member-role',
  '/organization/get-invitation',
  '/organization/leave',
  '/organization/list',
  '/organization/list-user-invitations',
  '/organization/reject-invitation',
  '/organization/set-active',
]);

const requiresTwoFactorSession = (path: string) =>
  (path.startsWith('/admin/') || path.startsWith('/organization/')) &&
  !TWO_FACTOR_EXEMPT_PATHS.has(path);

const isStaff = async (user: { id: string; role?: string | null }) =>
  user.role === 'admin' ||
  !!(await authDb().query.member.findFirst({
    where: eq(schema.member.userId, user.id),
    columns: { id: true },
  }));

const assertAdminTwoFactorSession = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx<
    { twoFactorEnabled?: boolean | null; role?: string | null },
    { loginMethod?: LoginMethod | null; impersonatedBy?: string | null }
  >(ctx);
  if (!session || hasTwoFactorSession(session)) return;

  const appliesToUser = ctx.path.startsWith('/admin/')
    ? session.user.role === 'admin'
    : await isStaff(session.user);
  if (appliesToUser)
    throw new APIError('FORBIDDEN', {
      message: 'Two-step verification is required',
      code: 'TWO_FACTOR_REQUIRED',
    });
};

// 帶著還沒啟用兩步驟驗證的 session 驗證 Email 驗證碼，plugin 會直接替帳號啟用，繞過 /two-factor/enable 的密碼確認
const OTP_PATHS = new Set(['/two-factor/send-otp', '/two-factor/verify-otp']);

const assertOtpNotEnabling = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx(ctx);
  if (session && !session.user.twoFactorEnabled)
    throw APIError.from(
      'BAD_REQUEST',
      TWO_FACTOR_ERROR_CODES.TWO_FACTOR_NOT_ENABLED,
    );
};

// 帶著 session 驗證時 plugin 不計錯誤次數也不鎖定帳號，能拿來猜驗證碼，要先走 /two-factor/challenge
const TWO_FACTOR_VERIFY_PATHS = new Set([
  '/two-factor/verify-backup-code',
  '/two-factor/verify-totp',
]);

const assertTwoFactorChallenged = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx<
    { twoFactorEnabled?: boolean | null },
    { loginMethod?: LoginMethod | null; impersonatedBy?: string | null }
  >(ctx);
  if (session?.user.twoFactorEnabled && !hasTwoFactorSession(session))
    throw APIError.from(
      'UNAUTHORIZED',
      TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE,
    );
};

// https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html
const TWO_FACTOR_SETTINGS_PATHS = new Set([
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
  '/two-factor/get-totp-uri',
]);

const assertTwoFactorSettingsChangeable = async (
  ctx: Parameters<typeof getSessionFromCtx>[0],
) => {
  const session = await getSessionFromCtx<
    { twoFactorEnabled?: boolean | null; role?: string | null },
    { loginMethod?: LoginMethod | null; impersonatedBy?: string | null }
  >(ctx);
  if (!session?.user.twoFactorEnabled || hasTwoFactorSession(session)) return;

  // 換手機又沒有備用碼的會員只剩 Email 驗證碼能登入，擋下就無法重新設定
  if (
    session.session.loginMethod === 'emailOtp' &&
    !(await isStaff(session.user))
  )
    return;

  throw new APIError('FORBIDDEN', {
    message: 'Sign in again with two-step verification to change its settings',
    code: 'TWO_FACTOR_SETTINGS_REQUIRE_TWO_FACTOR_SIGN_IN',
  });
};

const REVOKE_SESSION_PATHS = new Set([
  '/admin/revoke-user-session',
  '/admin/revoke-user-sessions',
]);

const countRevokedSessions = async (
  path: string,
  body: Record<string, unknown>,
): Promise<AuditRow | undefined> => {
  if (path === '/admin/revoke-user-session') {
    const token = asString(body.sessionToken);
    if (!token) return undefined;

    const row = await authDb().query.session.findFirst({
      where: eq(schema.session.token, token),
      columns: { userId: true },
    });

    return row ? { userId: row.userId, count: 1 } : undefined;
  }

  const userId = asCoercedId(body.userId);
  if (!userId) return undefined;

  const rows = await authDb().query.session.findMany({
    where: eq(schema.session.userId, userId),
    columns: { id: true },
  });

  return { userId, count: rows.length };
};

// LINE 只用來確認新客資格，不能登入，所以不能是最後一個連結的帳號
const assertKeepsLoginAccount = async (
  ctx: GenericEndpointContext,
  accountId: string | undefined,
) => {
  const session = await getSessionFromCtx(ctx);
  if (!session) return;

  const accounts = (
    await ctx.context.internalAdapter.findAccounts(session.user.id)
  ).filter(({ providerId }) => providerId !== LINE_PROVIDER_ID);
  if (accounts.length === 1 && accounts[0].id === accountId)
    throw APIError.from(
      'BAD_REQUEST',
      BASE_ERROR_CODES.FAILED_TO_UNLINK_LAST_ACCOUNT,
    );
};

type AuthHookState = {
  snapshot?: AuditRow;
  linkedUser?: AuditRow;
  selfDeletedUserId?: string;
  deletion?: { parent: DeletionParent; sinceId: string };
  passedName?: string;
};

const hookStates = new AsyncLocalStorage<{ state: AuthHookState }>();

export const runWithAuthHookState = <T>(fn: () => T) =>
  hookStates.run({ state: {} }, fn);

export const authHookState = () => {
  const store = hookStates.getStore();
  if (!store)
    throw new Error(
      'auth.api calls that keep hook state must run inside runWithAuthHookState',
    );

  return store.state;
};

export const passedNameStatus = (name: unknown) =>
  typeof name === 'string' && hookStates.getStore()?.state.passedName === name
    ? ('passed' as const)
    : undefined;

const moderateName = async (
  nameModeration: Pick<NameModerationService, 'moderate'>,
  name: unknown,
) => {
  if (typeof name !== 'string' || !name.trim()) return;
  assertNameLength(name);

  const status = await nameModeration.moderate(name);
  if (status === 'rejected')
    throw new APIError('BAD_REQUEST', {
      code: 'NAME_REJECTED',
      message: 'This name is not allowed. Please choose another.',
    });
  if (status === 'passed') authHookState().passedName = name;
};

export const createAuthHooks = (
  localizeError: LocalizeAuthError,
  nameModeration: Pick<NameModerationService, 'moderate'>,
) => ({
  before: createAuthMiddleware(async (ctx) => {
    try {
      if (ctx.path === '/sign-up/email')
        await moderateName(nameModeration, asRow(ctx.body)?.name);

      if (ctx.path === '/update-user') {
        const name = asRow(ctx.body)?.name;
        const session =
          name === undefined ? null : await getSessionFromCtx(ctx);
        if (session && name !== session.user.name)
          await moderateName(nameModeration, name);
      }

      if (ctx.path === '/sign-in/social') await rememberSignInLanguage(ctx);

      if (FRESH_SESSION_PATHS.has(ctx.path)) await assertFreshSession(ctx);

      if (OTP_PATHS.has(ctx.path)) await assertOtpNotEnabling(ctx);

      if (TWO_FACTOR_VERIFY_PATHS.has(ctx.path))
        await assertTwoFactorChallenged(ctx);

      // 信任裝置之後只用密碼登入就算通過兩步驟驗證，不能由 Email 驗證碼取得
      if (ctx.path === '/two-factor/verify-otp')
        return {
          context: { body: { ...asRow(ctx.body), trustDevice: false } },
        };

      // 用 Email 驗證碼啟用的帳號沒有備用碼
      if (
        ctx.path === '/two-factor/enable' &&
        asRow(ctx.body)?.method === 'otp'
      )
        throw APIError.from(
          'BAD_REQUEST',
          TWO_FACTOR_ERROR_CODES.OTP_NOT_CONFIGURED,
        );

      if (TWO_FACTOR_SETTINGS_PATHS.has(ctx.path))
        await assertTwoFactorSettingsChangeable(ctx);

      if (ctx.path === '/unlink-account')
        await assertKeepsLoginAccount(
          ctx,
          asString(asRow(ctx.body)?.accountId),
        );

      if (PASSKEY_REGISTER_PATHS.has(ctx.path))
        await assertPasskeyRegistrable(ctx);

      if (requiresTwoFactorSession(ctx.path))
        await assertAdminTwoFactorSession(ctx);

      if (
        ctx.path === '/admin/remove-user' ||
        SELF_DELETE_PATHS.has(ctx.path)
      ) {
        const session = await getSessionFromCtx(ctx);
        const isSelfDelete = SELF_DELETE_PATHS.has(ctx.path);
        const userId = isSelfDelete
          ? session?.user.id
          : session?.user.role === 'admin'
            ? asCoercedId(asRow(ctx.body)?.userId)
            : undefined;

        if (userId) {
          await assertUserDeletable(userId);
          if (isSelfDelete) authHookState().selfDeletedUserId = userId;
          authHookState().deletion = {
            parent: { table: 'user', id: userId },
            sinceId: await latestDeletedRecordId(),
          };
        }
      }

      if (requestsManyRoles(REQUESTED_ROLES[ctx.path]?.(asRow(ctx.body) ?? {})))
        throw new APIError('BAD_REQUEST', {
          message: 'A user can only have one role',
          code: 'USER_CAN_ONLY_HAVE_ONE_ROLE',
        });

      if (PLATFORM_ROLE_PATHS.has(ctx.path)) {
        const body = asRow(ctx.body) ?? {};
        if (
          ctx.path === '/admin/set-role' ||
          'role' in (asRow(body.data) ?? {})
        ) {
          const session = await getSessionFromCtx(ctx);
          if (
            session?.user.role === 'admin' &&
            session.user.id === asCoercedId(body.userId)
          )
            throw new APIError('BAD_REQUEST', {
              message: 'You cannot change your own role',
              code: 'YOU_CANNOT_CHANGE_YOUR_OWN_ROLE',
            });
        }
      }

      if (ctx.path === '/organization/delete') {
        const organizationId = asString(asRow(ctx.body)?.organizationId);
        if (organizationId)
          authHookState().deletion = {
            parent: { table: 'organization', id: organizationId },
            sinceId: await latestDeletedRecordId(),
          };
      }

      const managedMember = MANAGED_MEMBERS[ctx.path];
      if (managedMember) {
        const session = await getSessionFromCtx(ctx);
        const body = asRow(ctx.body) ?? {};
        if (session)
          await assertMayManageMember(
            session.user,
            managedMember(body),
            asString(body.organizationId) ||
              asString(asRow(session.session)?.activeOrganizationId),
          );
      }

      if (ctx.path === '/organization/leave') {
        const session = await getSessionFromCtx(ctx);
        const organizationId = asString(asRow(ctx.body)?.organizationId);
        const leaving =
          session && organizationId
            ? await authDb().query.member.findFirst({
                where: and(
                  eq(schema.member.organizationId, organizationId),
                  eq(schema.member.userId, session.user.id),
                ),
                columns: { id: true },
              })
            : undefined;
        if (leaving) await assertKeepsOwner(leaving.id);
      }

      if (ctx.path === '/organization/remove-team') {
        const teamId = asString(asRow(ctx.body)?.teamId);
        if (teamId)
          authHookState().deletion = {
            parent: { table: 'team', id: teamId },
            sinceId: await latestDeletedRecordId(),
          };
      }

      if (ORGANIZATION_WRITE_PATHS.has(ctx.path)) {
        const session = await getSessionFromCtx(ctx);
        if (session)
          await assertOrganizationOpen(
            ctx.path,
            asRow(ctx.body) ?? {},
            asString(asRow(session.session)?.activeOrganizationId),
          );
      }

      if (REVOKE_SESSION_PATHS.has(ctx.path)) {
        try {
          authHookState().snapshot = await runInAuthSavepoint(() =>
            countRevokedSessions(ctx.path, asRow(ctx.body) ?? {}),
          );
        } catch (error) {
          logger.error('Failed to snapshot audit target', error);
        }
      }

      // 換下的頭像要有異動紀錄，孤兒圖片清理才會保留 7 天
      if (ctx.path === '/update-user' && 'image' in (asRow(ctx.body) ?? {})) {
        const session = await getSessionFromCtx(ctx);
        if (session)
          try {
            authHookState().snapshot = await runInAuthSavepoint(() =>
              findRow({ resource: 'user', id: session.user.id }),
            );
          } catch (error) {
            logger.error('Failed to snapshot audit target', error);
          }
      }

      const target = BEFORE_TARGETS[ctx.path]?.(asRow(ctx.body) ?? {});
      if (!target) return;

      try {
        authHookState().snapshot = await runInAuthSavepoint(() =>
          findRow(target),
        );
      } catch (error) {
        logger.error('Failed to snapshot audit target', error);
      }
    } catch (error) {
      throw localizeError(error, ctx.headers);
    }
  }),
  after: createAuthMiddleware(async (ctx) => {
    const store = hookStates.getStore();
    const {
      snapshot: before,
      selfDeletedUserId,
      deletion,
    } = store?.state ?? {};
    if (store) store.state = {};

    if (deletion && !isAPIError(ctx.context.returned))
      try {
        await runInAuthSavepoint(() =>
          mergePreDeletedChildren(deletion.parent, deletion.sinceId),
        );
      } catch (error) {
        logger.error(
          'Failed to merge pre-deleted rows into their batch',
          error,
        );
      }

    if (selfDeletedUserId && !isAPIError(ctx.context.returned))
      try {
        await runInAuthSavepoint(async () => {
          const remaining = await authDb().query.user.findFirst({
            where: eq(schema.user.id, selfDeletedUserId),
            columns: { id: true },
          });
          if (!remaining) await forgetDeletedUser(selfDeletedUserId);
        });
      } catch (error) {
        logger.error('Failed to erase deleted account copies', error);
      }

    const roleTargetId = asCoercedId(asRow(ctx.body)?.userId);
    const removedMembers =
      PLATFORM_ROLE_PATHS.has(ctx.path) &&
      roleTargetId &&
      !isAPIError(ctx.context.returned)
        ? await removeRevokedPlatformAdminMemberships(roleTargetId)
        : [];

    const returned = asRow(ctx.context.returned);
    if (!returned || isAPIError(returned)) return;

    const events = [
      ...toEvents(ctx.path, asRow(ctx.body) ?? {}, returned, before),
      ...removedMembers.map((row): Event => ({
        target: { resource: 'member', id: row.id },
        before: row,
      })),
    ];
    if (!events.length) return;

    try {
      const actor =
        ctx.context.session?.user ?? (await getSessionFromCtx(ctx))?.user;
      if (!actor) return;

      await runInAuthSavepoint(async () => {
        for (const event of events) await writeAuditEvent(actor, event);
      });
    } catch (error) {
      logger.error('Failed to write audit log', error);
    }
  }),
});
