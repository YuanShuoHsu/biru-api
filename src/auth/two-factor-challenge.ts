// https://better-auth.com/docs/plugins/2fa#sign-in-with-2fa
// https://better-auth.com/docs/concepts/plugins

import type { BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  sensitiveSessionMiddleware,
} from 'better-auth/api';
import { deleteSessionCookie } from 'better-auth/cookies';
import { generateRandomString } from 'better-auth/crypto';
import { TWO_FACTOR_ERROR_CODES } from 'better-auth/plugins';

const TWO_FACTOR_COOKIE = 'two_factor';
const TWO_FACTOR_COOKIE_MAX_AGE = 600;

// twoFactor plugin 只攔密碼登入。這裡替已登入但沒通過兩步驟驗證的 session（例如 Google 登入）發出同一種挑戰，
// 之後由 plugin 自己的 verify 端點計算錯誤次數、鎖定帳號並換發 session
export const twoFactorChallenge = () =>
  ({
    id: 'two-factor-challenge',
    endpoints: {
      challengeTwoFactor: createAuthEndpoint(
        '/two-factor/challenge',
        { method: 'POST', use: [sensitiveSessionMiddleware] },
        async (ctx) => {
          const { user } = ctx.context.session;
          if (!(user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled)
            throw APIError.from(
              'BAD_REQUEST',
              TWO_FACTOR_ERROR_CODES.TWO_FACTOR_NOT_ENABLED,
            );

          const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, {
            maxAge: TWO_FACTOR_COOKIE_MAX_AGE,
          });
          const identifier = `2fa-${generateRandomString(20)}`;
          const expiresAt = new Date(
            Date.now() + TWO_FACTOR_COOKIE_MAX_AGE * 1000,
          );
          await ctx.context.internalAdapter.createVerificationValue({
            value: user.id,
            identifier,
            expiresAt,
          });
          await ctx.context.internalAdapter.createVerificationValue({
            value: '0',
            identifier: `2fa-attempts-${identifier}`,
            expiresAt,
          });
          // 請求帶著 session 時 verify 端點不會換發 session；舊 session 由 multiSession 在通過驗證後刪除
          deleteSessionCookie(ctx, true);
          await ctx.setSignedCookie(
            cookie.name,
            identifier,
            ctx.context.secret,
            cookie.attributes,
          );

          return ctx.json({ twoFactorRedirect: true });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
