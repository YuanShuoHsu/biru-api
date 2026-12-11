import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import type { AuthService } from '@thallesp/nestjs-better-auth';

import { AdminGuard } from './admin.guard.js';

describe('AdminGuard', () => {
  const setup = (session: unknown) => {
    const getSession = vi.fn().mockResolvedValue(session);
    const authService = { api: { getSession } } as unknown as AuthService;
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
    const { getSession, canActivate } = setup({ user: { role: 'admin' } });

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
});
