// https://www.better-auth.com/docs/concepts/database#database-hooks
// https://www.better-auth.com/docs/plugins/2fa
// https://www.better-auth.com/docs/plugins/admin#impersonate-user

import type { GenericEndpointContext } from 'better-auth';
import { eq } from 'drizzle-orm';

import * as schema from '../db/schema/index.js';
import { type LoginMethod, loginMethods } from '../db/schema/users.js';

import { authDb } from './auth-transaction.js';

type EndpointContext = { path?: string } | null;

const LOGIN_METHOD_BY_PATH: Record<string, LoginMethod> = {
  '/sign-in/email': 'password',
  '/two-factor/verify-totp': 'twoFactor',
  '/two-factor/verify-otp': 'twoFactor',
  '/two-factor/verify-backup-code': 'twoFactor',
  '/passkey/verify-authentication': 'passkey',
  '/sign-in/social': 'social',
  '/verify-email': 'emailVerification',
};

// 啟用兩步驟驗證的帳號用密碼登入時，twoFactor plugin 的 after hook 只在信任裝置上保留這個 session，其餘會刪掉並改走驗證頁
const twoFactorEnabled = async (userId: string) =>
  !!(
    await authDb().query.user.findFirst({
      where: eq(schema.user.id, userId),
      columns: { twoFactorEnabled: true },
    })
  )?.twoFactorEnabled;

export const loginMethodOf = async (
  context: EndpointContext,
  userId: string,
): Promise<LoginMethod | undefined> => {
  const path = context?.path;
  if (!path) return undefined;
  if (path.startsWith('/callback/')) return 'social';

  const method = LOGIN_METHOD_BY_PATH[path];
  if (method === 'password' && (await twoFactorEnabled(userId)))
    return 'trustedDevice';

  return method;
};

// admin plugin 在 /admin/impersonate-user 以平台管理員自己的 session 驗證後才建立模擬 session
export const impersonatorLoginMethod = (
  context: GenericEndpointContext | null,
): LoginMethod | null =>
  loginMethods.find(
    (method) => method === context?.context.session?.session.loginMethod,
  ) ?? null;

const TWO_FACTOR_LOGIN_METHODS = new Set<LoginMethod>([
  'twoFactor',
  'trustedDevice',
  'passkey',
]);

// 模擬 session 的登入方式取自發起的平台管理員，兩步驟驗證是他通過的，與被模擬者是否啟用無關
export const hasTwoFactorSession = ({
  user,
  session,
}: {
  user: { twoFactorEnabled?: boolean | null };
  session: { loginMethod?: LoginMethod | null; impersonatedBy?: string | null };
}) =>
  (!!session.impersonatedBy || !!user.twoFactorEnabled) &&
  !!session.loginMethod &&
  TWO_FACTOR_LOGIN_METHODS.has(session.loginMethod);

// 電子簽署要由本人以兩步驟驗證或通行金鑰登入，平台管理員模擬登入時不能代簽
export const canSignAsUser = (
  session: Parameters<typeof hasTwoFactorSession>[0] | null,
): boolean =>
  !!session && !session.session.impersonatedBy && hasTwoFactorSession(session);
