import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import type { TabletPurpose } from '../db/schema/tablets.js';

import { CurrentTabletController } from './current-tablet.controller.js';
import {
  isValidTabletSocketToken,
  TABLET_DEVICE_COOKIE,
} from './tablet-credentials.js';
import {
  type AuthenticatedTablet,
  RequireTablet,
  TabletDeviceGuard,
} from './tablet-device.guard.js';
import type { PairedTablet, TabletsService } from './tablets.service.js';

const paired: PairedTablet = {
  id: 'tablet',
  name: '點餐平板',
  purpose: 'order',
  organizationId: 'org',
  organizationSlug: 'biru',
  organizationName: 'Biru',
  dineInTableCount: 8,
};

class Handlers {
  @RequireTablet()
  any() {}

  @RequireTablet('waitlist')
  waitlist() {}
}

const contextFor = (
  handler: keyof Handlers,
  cookies: Record<string, unknown>,
) => {
  const request = { cookies } as Request & { tablet?: AuthenticatedTablet };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Handlers.prototype[handler],
    getClass: () => Handlers,
  } as unknown as ExecutionContext;
  return { request, context };
};

describe('TabletDeviceGuard', () => {
  const findByCredential = vi.fn();
  const guard = new TabletDeviceGuard(new Reflector(), {
    findByCredential,
  } as unknown as TabletsService);

  beforeEach(() => {
    findByCredential.mockReset();
  });

  it('沒有 cookie 或憑證無效時回 401', async () => {
    findByCredential.mockResolvedValue(null);

    for (const cookies of [{}, { [TABLET_DEVICE_COOKIE]: ['x'] }])
      await expect(
        guard.canActivate(contextFor('any', cookies).context),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'tabletNotPaired' },
      });
    expect(findByCredential).not.toHaveBeenCalled();

    await expect(
      guard.canActivate(
        contextFor('any', { [TABLET_DEVICE_COOKIE]: 'revoked' }).context,
      ),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('憑證有效時把平板放到 request 上', async () => {
    findByCredential.mockResolvedValue(paired);
    const { request, context } = contextFor('any', {
      [TABLET_DEVICE_COOKIE]: 'secret',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(findByCredential).toHaveBeenCalledWith('secret');
    expect(request.tablet).toEqual({ ...paired, credential: 'secret' });
  });

  it.each<[TabletPurpose, number | true]>([
    ['waitlist', true],
    ['order', 403],
  ])('限定用途的路由：%s 平板 → %s', async (purpose, expected) => {
    findByCredential.mockResolvedValue({ ...paired, purpose });
    const result = guard.canActivate(
      contextFor('waitlist', { [TABLET_DEVICE_COOKIE]: 'secret' }).context,
    );

    if (expected === true) await expect(result).resolves.toBe(true);
    else
      await expect(result).rejects.toMatchObject({
        status: expected,
        response: { code: 'tabletPurposeNotAllowed' },
      });
  });
});

describe('CurrentTabletController', () => {
  it('回傳平板與門市、socket token，更新最後上線並延長憑證 cookie，不回傳憑證與門市 id', async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    const touch = vi.fn();
    const controller = new CurrentTabletController({
      touch,
    } as unknown as TabletsService);
    const res = { cookie: vi.fn() };

    const body = await controller.current(
      { ...paired, credential: 'secret' },
      res as unknown as Response,
    );

    expect(body).toEqual({
      id: 'tablet',
      name: '點餐平板',
      purpose: 'order',
      organizationSlug: 'biru',
      organizationName: 'Biru',
      dineInTableCount: 8,
      socketToken: expect.any(String),
    });
    expect(isValidTabletSocketToken('tablet', body.socketToken)).toBe(true);
    expect(isValidTabletSocketToken('other', body.socketToken)).toBe(false);
    expect(touch).toHaveBeenCalledWith('tablet');
    expect(res.cookie).toHaveBeenCalledWith(
      TABLET_DEVICE_COOKIE,
      'secret',
      expect.objectContaining({ httpOnly: true }),
    );
  });
});
