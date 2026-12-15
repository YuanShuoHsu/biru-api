// https://www.better-auth.com/docs/concepts/database#database-hooks
// https://www.better-auth.com/docs/plugins/2fa

import { eq } from 'drizzle-orm';

import * as schema from '../db/schema/index.js';
import type { LoginMethod } from '../db/schema/users.js';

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

const TWO_FACTOR_LOGIN_METHODS = new Set<LoginMethod>([
  'twoFactor',
  'trustedDevice',
  'passkey',
]);

export const hasTwoFactorSession = ({
  user,
  session,
}: {
  user: { twoFactorEnabled?: boolean | null };
  session: { loginMethod?: LoginMethod | null };
}) =>
  !!user.twoFactorEnabled &&
  !!session.loginMethod &&
  TWO_FACTOR_LOGIN_METHODS.has(session.loginMethod);
