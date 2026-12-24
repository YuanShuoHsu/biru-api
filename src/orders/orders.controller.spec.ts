import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import type { Auth } from '../auth/index.js';
import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import type { TabletsService } from '../tablets/tablets.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import type { OrderQrService } from './order-qr.service.js';
import { OrdersController } from './orders.controller.js';
import type { OrdersService } from './orders.service.js';

describe('OrdersController 店內平板', () => {
  const tablet = { id: 'tablet' };
  const createOrder = vi.fn().mockResolvedValue({ id: 'order' });
  const estimatePoints = vi.fn().mockResolvedValue({ expectedPoints: 0 });
  const findPaymentMethods = vi.fn().mockResolvedValue([]);
  const quote = vi.fn().mockResolvedValue({ items: [] });
  const controller = new OrdersController(
    {} as never,
    {} as never,
    {
      renewSession: vi.fn().mockResolvedValue(null),
    } as unknown as OrderQrService,
    {
      createOrder,
      estimatePoints,
      findPaymentMethods,
      quote,
    } as unknown as OrdersService,
    {} as never,
    {
      findByCredential: vi.fn((credential: unknown) =>
        Promise.resolve(credential === 'paired' ? tablet : null),
      ),
    } as unknown as TabletsService,
  );

  beforeAll(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [{ [TABLET_DEVICE_COOKIE]: 'paired' }, true],
    [{ [TABLET_DEVICE_COOKIE]: 'revoked' }, false],
    [{}, false],
  ])(
    'cookie %o 查詢付款方式與送單都以 isTablet=%s 判斷，平板試算與送單不帶登入會員',
    async (cookies, isTablet) => {
      const req = { cookies } as Request;
      const session = {
        session: {},
        user: { id: 'user' },
      } as UserSession<Auth>;
      const cart = { items: [], mode: 'counter' as const };

      await controller.findPaymentMethods('biru', { mode: 'counter' }, req);
      await controller.create(
        'biru',
        { mode: 'counter' } as CreateOrderDto,
        null,
        'zh-TW',
        session,
        req,
        {} as Response,
      );

      expect(findPaymentMethods).toHaveBeenLastCalledWith('biru', {
        isTablet,
        mode: 'counter',
      });
      expect(createOrder.mock.lastCall?.[2]).toBe(isTablet ? null : 'user');
      await controller.quote('biru', cart, session, req);
      await controller.estimatePoints('biru', cart, session, req);
      expect(quote.mock.lastCall?.[2]).toBe(isTablet ? null : 'user');
      expect(quote.mock.lastCall?.[3]).toBe(isTablet ? tablet : null);
      expect(estimatePoints.mock.lastCall?.[2]).toBe(isTablet ? null : 'user');
      expect(createOrder.mock.lastCall?.[7]).toBe(isTablet ? tablet : null);
    },
  );

  it.each([
    ['兩步驟驗證', { loginMethod: 'twoFactor' }, true],
    ['密碼', { loginMethod: 'password' }, false],
    ['模擬登入', { impersonatedBy: 'root', loginMethod: 'twoFactor' }, false],
  ])('用%s登入時，能簽署就食名單為 %s', async (_, login, canSign) => {
    const req = { cookies: {}, headers: {}, ip: '203.0.113.7' } as Request;
    const session = {
      session: login,
      user: { id: 'user', twoFactorEnabled: true },
    } as UserSession<Auth>;

    await controller.create(
      'biru',
      { mode: 'counter' } as CreateOrderDto,
      null,
      'zh-TW',
      session,
      req,
      {} as Response,
    );
    await controller.quote(
      'biru',
      { items: [], mode: 'counter' },
      session,
      req,
    );

    expect(createOrder.mock.lastCall?.[8]).toEqual(
      canSign ? { ipAddress: '203.0.113.7' } : null,
    );
    expect(quote.mock.lastCall?.[4]).toBe(canSign);
  });
});
