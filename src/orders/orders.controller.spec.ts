import type { Request, Response } from 'express';

import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import type { TabletsService } from '../tablets/tablets.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import type { OrderQrService } from './order-qr.service.js';
import { OrdersController } from './orders.controller.js';
import type { OrdersService } from './orders.service.js';

describe('OrdersController 店內平板', () => {
  const createOrder = vi.fn().mockResolvedValue({ id: 'order' });
  const findPaymentMethods = vi.fn().mockResolvedValue([]);
  const controller = new OrdersController(
    {} as never,
    {} as never,
    {
      renewSession: vi.fn().mockResolvedValue(null),
    } as unknown as OrderQrService,
    { createOrder, findPaymentMethods } as unknown as OrdersService,
    {} as never,
    {
      findByCredential: vi.fn((credential: unknown) =>
        Promise.resolve(credential === 'paired' ? { id: 'tablet' } : null),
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
    'cookie %o 查詢付款方式與送單都以 isTablet=%s 判斷',
    async (cookies, isTablet) => {
      const req = { cookies } as Request;

      await controller.findPaymentMethods('biru', { mode: 'counter' }, req);
      await controller.create(
        'biru',
        { mode: 'counter' } as CreateOrderDto,
        null,
        'zh-TW',
        null,
        req,
        {} as Response,
      );

      expect(findPaymentMethods).toHaveBeenLastCalledWith('biru', {
        isTablet,
        mode: 'counter',
      });
      expect(createOrder.mock.lastCall?.[7]).toBe(isTablet);
    },
  );
});
