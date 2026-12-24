import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import type { AuthService } from '@thallesp/nestjs-better-auth';

import type { Auth } from '../../auth/index.js';

import { AdminGuard } from './admin.guard.js';

describe('AdminGuard', () => {
  const setup = (session: unknown) => {
    const getSession = vi.fn().mockResolvedValue(session);
    const authService = { api: { getSession } } as unknown as AuthService<Auth>;
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({ headers: { cookie: 'session=abc' } }),
      }),
    } as unknown as ExecutionContext;

    return {
      getSession,
      canActivate: () => new AdminGuard(authService).canActivate(context),
    };
  };

  it('以請求的 header 查 session，平台管理員通過', async () => {
    const { getSession, canActivate } = setup({
      user: { role: 'admin', twoFactorEnabled: true },
      session: { loginMethod: 'twoFactor' },
    });

    await expect(canActivate()).resolves.toBe(true);
    expect(
      (getSession.mock.calls[0][0] as { headers: Headers }).headers.get(
        'cookie',
      ),
    ).toBe('session=abc');
  });

  it.each([
    ['非平台管理員', { user: { role: 'user' } }],
    ['沒有角色', { user: {} }],
    ['未登入', null],
  ])('%s回 403，帶代碼', async (_, session) => {
    const error = await setup(session)
      .canActivate()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toEqual({
      error: 'Forbidden',
      code: 'forbidden',
      message: 'Forbidden',
    });
  });

  it.each([
    ['未啟用兩步驟驗證', { twoFactorEnabled: false }, 'twoFactor'],
    ['以密碼登入', { twoFactorEnabled: true }, 'password'],
    ['以 Google 登入', { twoFactorEnabled: true }, 'social'],
    ['以 Email 驗證碼登入', { twoFactorEnabled: true }, 'emailOtp'],
    ['沒有登入方式', { twoFactorEnabled: true }, null],
  ])('平台管理員%s時回 403 twoFactorRequired', async (_, user, loginMethod) => {
    const error = await setup({
      user: { role: 'admin', ...user },
      session: { loginMethod },
    })
      .canActivate()
      .catch((caught: unknown) => caught);

    expect((error as ForbiddenException).getResponse()).toEqual({
      error: 'Forbidden',
      code: 'twoFactorRequired',
      message: 'Two-step verification is required',
    });
  });

  it.each(['trustedDevice', 'passkey'])(
    '平台管理員以 %s 登入時通過',
    async (loginMethod) => {
      await expect(
        setup({
          user: { role: 'admin', twoFactorEnabled: true },
          session: { loginMethod },
        }).canActivate(),
      ).resolves.toBe(true);
    },
  );
});
