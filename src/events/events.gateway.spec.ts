import { Logger } from '@nestjs/common';
import { EXCEPTION_FILTERS_METADATA } from '@nestjs/common/constants';
import type { AuthService } from '@thallesp/nestjs-better-auth';
import type { Namespace, Socket } from 'socket.io';

import type { Auth } from '../auth/index.js';
import { AllWsExceptionsFilter } from '../common/filters/all-ws-exceptions.filter.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PublicMenusService } from '../menus/menus-public.service.js';
import type { OrdersService } from '../orders/orders.service.js';
import type { PrepEstimateService } from '../orders/prep-estimate.service.js';
import type { SharedCartsService } from '../shared-carts/shared-carts.service.js';
import { tabletSocketToken } from '../tablets/tablet-credentials.js';
import type { TabletsService } from '../tablets/tablets.service.js';
import type { WaitlistService } from '../waitlist/waitlist.service.js';

import { EventsGateway } from './events.gateway.js';

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

describe('EventsGateway exception filter', () => {
  it('整個 gateway 掛上 AllWsExceptionsFilter', () => {
    expect(
      Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, EventsGateway),
    ).toEqual([AllWsExceptionsFilter]);
  });
});

describe('EventsGateway prepEstimateUpdated', () => {
  const setup = (rooms: string[]) => {
    const estimate = {
      basis: 'leadTime',
      estimatedMinutes: 15,
      queuedOrders: 1,
    };
    const findByOrganizationId = vi.fn().mockResolvedValue(estimate);
    const existingOrganizationIds = vi.fn((ids: string[]) =>
      Promise.resolve(ids.filter((id) => id !== 'fake')),
    );
    const emit = vi.fn();
    const to = vi.fn((_room: string) => ({ emit }));
    const gateway = new EventsGateway(
      {} as AuthService<Auth>,
      {} as PublicMenusService,
      {} as OrdersService,
      {
        existingOrganizationIds,
        findByOrganizationId,
      } as unknown as PrepEstimateService,
      {} as WaitlistService,
      {} as SharedCartsService,
      {} as TabletsService,
      {} as DrizzleDB,
    );
    gateway.server = {
      adapter: { rooms: new Map(rooms.map((room) => [room, new Set()])) },
      in: () => ({ fetchSockets: () => Promise.resolve([]) }),
      to,
    } as unknown as Namespace;

    return { emit, estimate, findByOrganizationId, gateway, to };
  };

  const statusUpdated = (gateway: EventsGateway, organizationId = 'org') =>
    gateway.handleOrderStatusUpdated({
      orderId: 'o1',
      orderStatus: 'OrderPickupAvailable',
      organizationId,
    });

  it('同一店同一個 tick 的多次狀態變更只重算一次', async () => {
    const { emit, estimate, findByOrganizationId, gateway } = setup([
      'org:org',
    ]);

    statusUpdated(gateway);
    statusUpdated(gateway);
    await nextTick();
    await nextTick();

    expect(findByOrganizationId).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('prepEstimateUpdated', estimate);
  });

  it('訂單更新帶 prepEstimateChanged 時才重算', async () => {
    const { findByOrganizationId, gateway } = setup(['org:org']);

    gateway.handleOrderUpdated({ orderId: 'o1', organizationId: 'org' });
    await nextTick();
    expect(findByOrganizationId).not.toHaveBeenCalled();

    gateway.handleOrderUpdated({
      orderId: 'o1',
      organizationId: 'org',
      prepEstimateChanged: true,
    });
    await nextTick();
    expect(findByOrganizationId).toHaveBeenCalledOnce();
  });

  it('預約單開始製作時通知公開取餐看板', () => {
    const { emit, gateway, to } = setup([]);

    gateway.handleOrderFired({ orderId: 'o1', organizationId: 'org' });

    expect(to.mock.calls).toEqual([['public-orders-board:org']]);
    expect(emit).toHaveBeenCalledWith('orderBoardUpdated');
  });

  it('桌邊呼叫只通知該門市的客人與看板', () => {
    const { emit, gateway, to } = setup([]);

    gateway.handleServiceCallUpdated({ organizationId: 'org', tableNumber: 3 });

    expect(to.mock.calls).toEqual([['org:org']]);
    expect(emit).toHaveBeenCalledWith('tableServiceCallsUpdated', {
      tableNumber: 3,
    });
  });

  it('沒有訂閱者的店不重算', async () => {
    const { findByOrganizationId, gateway } = setup(['org:other']);

    statusUpdated(gateway);
    await nextTick();

    expect(findByOrganizationId).not.toHaveBeenCalled();
  });

  it('定期重算時值沒變就不推', async () => {
    const { emit, gateway } = setup(['public-orders-board:org']);

    await gateway.refreshPrepEstimates();
    await nextTick();
    await nextTick();
    await gateway.refreshPrepEstimates();
    await nextTick();
    await nextTick();

    expect(
      emit.mock.calls.filter(([event]) => event === 'prepEstimateUpdated'),
    ).toHaveLength(1);
  });

  it('定期重算只估算存在的店', async () => {
    const { findByOrganizationId, gateway } = setup(['org:org', 'org:fake']);

    await gateway.refreshPrepEstimates();
    await nextTick();

    expect(findByOrganizationId).toHaveBeenCalledExactlyOnceWith('org');
  });

  it('同一店先發的重算較晚回來時不推舊值', async () => {
    const { emit, findByOrganizationId, gateway } = setup(['org:org']);
    let resolveOlder: (estimate: unknown) => void = () => {};
    const older = new Promise((resolve) => {
      resolveOlder = resolve;
    });
    const newer = { basis: 'leadTime', estimatedMinutes: 30, queuedOrders: 3 };
    findByOrganizationId
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce(newer);

    statusUpdated(gateway);
    await nextTick();
    statusUpdated(gateway);
    await nextTick();
    await nextTick();
    resolveOlder({ basis: 'leadTime', estimatedMinutes: 15, queuedOrders: 1 });
    await nextTick();

    expect(findByOrganizationId).toHaveBeenCalledTimes(2);
    expect(
      emit.mock.calls.filter(([event]) => event === 'prepEstimateUpdated'),
    ).toEqual([['prepEstimateUpdated', newer]]);
  });
});

type FakeUser = {
  id: string;
  role?: string;
  banned?: boolean;
  banExpires?: Date | null;
  memberRole?: 'owner' | 'admin' | 'member';
};

describe('EventsGateway protected rooms', () => {
  const setup = (users: FakeUser[]) => {
    const rooms = new Map<string, Set<string>>();
    const received = new Map<string, unknown[][]>();
    const userIdOf = new Map<string, string | undefined>();
    const findMany = vi.fn(() =>
      Promise.resolve(
        users.map(
          ({
            id,
            role = 'user',
            banned = false,
            banExpires = null,
            memberRole,
          }) => ({
            id,
            role,
            banned,
            banExpires,
            members: memberRole ? [{ role: memberRole }] : [],
          }),
        ),
      ),
    );
    const gateway = new EventsGateway(
      {} as AuthService<Auth>,
      {} as PublicMenusService,
      {} as OrdersService,
      {
        findByOrganizationId: () => Promise.resolve(null),
      } as unknown as PrepEstimateService,
      {} as WaitlistService,
      {} as SharedCartsService,
      {} as TabletsService,
      { query: { user: { findMany } } } as unknown as DrizzleDB,
    );
    gateway.server = {
      adapter: { rooms },
      in: (room: string) => ({
        fetchSockets: () =>
          Promise.resolve(
            [...(rooms.get(room) ?? [])].map((id) => ({
              id,
              data: { userId: userIdOf.get(id) },
              leave: (left: string) => rooms.get(left)?.delete(id),
            })),
          ),
      }),
      to: (target: string | string[]) => ({
        emit: (...args: unknown[]) => {
          for (const id of [target]
            .flat()
            .flatMap((t) => [...(rooms.get(t) ?? [t])]))
            received.set(id, [...(received.get(id) ?? []), args]);
        },
      }),
    } as unknown as Namespace;

    const connect = (socketId: string, room: string, userId?: string) => {
      userIdOf.set(socketId, userId);
      rooms.set(room, (rooms.get(room) ?? new Set()).add(socketId));
    };
    const receivedBy = (socketId: string) => received.get(socketId) ?? [];

    return { connect, findMany, gateway, receivedBy, rooms };
  };

  it('移出門市的成員在下一次推播前離開看板且收不到，仍是成員的照常收到', async () => {
    const { connect, gateway, receivedBy, rooms } = setup([
      { id: 'removed' },
      { id: 'staff', memberRole: 'member' },
    ]);
    connect('a', 'orders-board:org', 'removed');
    connect('b', 'orders-board:org', 'staff');

    gateway.handleOrderUpdated({ orderId: 'o1', organizationId: 'org' });
    await nextTick();

    expect(receivedBy('a')).toEqual([]);
    expect(receivedBy('b')).toEqual([['orderUpdated']]);
    expect([...rooms.get('orders-board:org')!]).toEqual(['b']);
  });

  it('停權的使用者收不到含食材名稱的低庫存通知', async () => {
    const { connect, gateway, receivedBy, rooms } = setup([
      { id: 'banned', memberRole: 'owner', banned: true },
      { id: 'staff', memberRole: 'admin' },
    ]);
    connect('a', 'inventory:org', 'banned');
    connect('b', 'inventory:org', 'staff');
    const ingredients = [{ id: 'i1', name: { 'zh-TW': '牛奶' } }];

    gateway.handleLowStockReached({
      organizationId: 'org',
      ingredients,
    } as never);
    await nextTick();

    expect(receivedBy('a')).toEqual([]);
    expect(receivedBy('b')).toEqual([
      ['lowStockReached', { organizationId: 'org', ingredients }],
    ]);
    expect([...rooms.get('inventory:org')!]).toEqual(['b']);
  });

  it('停權已到期的成員照常收到', async () => {
    const { connect, gateway, receivedBy } = setup([
      {
        id: 'staff',
        memberRole: 'member',
        banned: true,
        banExpires: new Date(Date.now() - 1000),
      },
    ]);
    connect('a', 'waitlist:org', 'staff');

    gateway.handleWaitlistUpdated({ organizationId: 'org', ticket: null });
    await nextTick();

    expect(receivedBy('a')).toEqual([['waitlistUpdated']]);
  });

  it('訂位有變動時推給開著訂位頁的店員', async () => {
    const { connect, gateway, receivedBy } = setup([
      { id: 'staff', memberRole: 'member' },
    ]);
    connect('a', 'reservations:org', 'staff');

    gateway.handleReservationUpdated({
      change: 'booked',
      organizationId: 'org',
      reservationId: 'r1',
    });
    await nextTick();

    expect(receivedBy('a')).toEqual([['reservationsUpdated']]);
  });

  it('不是成員的平台管理員照常收到', async () => {
    const { connect, gateway, receivedBy } = setup([
      { id: 'platform', role: 'admin' },
    ]);
    connect('a', 'waitlist:org', 'platform');

    gateway.handleWaitlistUpdated({ organizationId: 'org', ticket: null });
    await nextTick();

    expect(receivedBy('a')).toEqual([['waitlistUpdated']]);
  });

  it('沒有登記使用者的 socket 被移出受保護的 room', async () => {
    const { connect, gateway, receivedBy, rooms } = setup([]);
    connect('a', 'orders-board:org');

    gateway.handleOrderUpdated({ orderId: 'o1', organizationId: 'org' });
    await nextTick();

    expect(receivedBy('a')).toEqual([]);
    expect(rooms.get('orders-board:org')!.size).toBe(0);
  });

  it('訂單狀態變更時移出門市的成員收不到看板更新，訂單 room 與公開看板照常', async () => {
    const { connect, gateway, receivedBy, rooms } = setup([
      { id: 'removed' },
      { id: 'staff', memberRole: 'member' },
    ]);
    connect('a', 'orders-board:org', 'removed');
    connect('b', 'orders-board:org', 'staff');
    connect('guest', 'order:o1');
    connect('screen', 'public-orders-board:org');

    gateway.handleOrderStatusUpdated({
      orderId: 'o1',
      orderStatus: 'OrderPickupAvailable',
      organizationId: 'org',
    });
    await nextTick();

    expect(receivedBy('a')).toEqual([]);
    expect(receivedBy('b')).toEqual([['orderUpdated']]);
    expect(receivedBy('guest')).toEqual([
      ['orderStatusUpdated', { orderStatus: 'OrderPickupAvailable' }],
    ]);
    expect(receivedBy('screen')).toEqual([['orderBoardUpdated']]);
    expect([...rooms.get('orders-board:org')!]).toEqual(['b']);
  });

  it('權限查詢失敗時只記錄錯誤，不推播也不拋出', async () => {
    const { connect, findMany, gateway, receivedBy } = setup([
      { id: 'staff', memberRole: 'member' },
    ]);
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    findMany.mockRejectedValueOnce(new Error('db down'));
    connect('a', 'inventory:org', 'staff');

    expect(() =>
      gateway.handleLowStockReached({
        organizationId: 'org',
        ingredients: [],
      } as never),
    ).not.toThrow();
    await nextTick();

    expect(receivedBy('a')).toEqual([]);
    expect(logError).toHaveBeenCalledOnce();
    logError.mockRestore();
  });

  it('room 沒人時不查詢權限', async () => {
    const { findMany, gateway } = setup([]);

    gateway.handleOrderUpdated({ orderId: 'o1', organizationId: 'org' });
    await nextTick();

    expect(findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['leaveOrder', { orderId: 'o1' }, 'order:o1'],
    ['leaveOrderMenu', { organizationId: 'org' }, 'org:org'],
    ['leaveOrdersBoard', { organizationId: 'org' }, 'orders-board:org'],
    [
      'leavePublicOrdersBoard',
      { organizationId: 'org' },
      'public-orders-board:org',
    ],
    ['leaveWaitlist', { organizationId: 'org' }, 'waitlist:org'],
    ['leavePublicWaitlist', { organizationId: 'org' }, 'public-waitlist:org'],
    ['leaveReservations', { organizationId: 'org' }, 'reservations:org'],
    ['leaveInventory', { organizationId: 'org' }, 'inventory:org'],
  ] as const)('%s 離開 room', async (handler, body, room) => {
    const { gateway } = setup([]);
    const leave = vi.fn();

    await (gateway[handler] as (client: Socket, body: object) => Promise<void>)(
      { data: {}, leave } as unknown as Socket,
      body,
    );

    expect(leave).toHaveBeenCalledExactlyOnceWith(room);
  });
});

describe('EventsGateway room joins', () => {
  const deferred = <T>() => {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const setup = (
    users: FakeUser[] = [{ id: 'staff', memberRole: 'member' }],
  ) => {
    const session = deferred<{
      user: { id: string; twoFactorEnabled?: boolean };
      session?: { loginMethod: string | null };
    } | null>();
    const canRead = deferred<boolean>();
    const canReadOrderById = vi.fn(
      (_orderId: string, _user: unknown, _accessToken: string | null) =>
        canRead.promise,
    );
    const isActive = vi.fn((_tabletId: string) => canRead.promise);
    const gateway = new EventsGateway(
      {
        api: { getSession: () => session.promise },
      } as unknown as AuthService<Auth>,
      {
        findOrderMenu: () => Promise.resolve(null),
      } as unknown as PublicMenusService,
      {
        canReadOrderById,
        listPublicBoardByOrganizationId: () => Promise.resolve([]),
      } as unknown as OrdersService,
      {} as PrepEstimateService,
      {
        getPublicStatusByOrganizationId: () => Promise.resolve(null),
      } as unknown as WaitlistService,
      {} as SharedCartsService,
      { isActive } as unknown as TabletsService,
      {
        query: {
          user: {
            findMany: () =>
              Promise.resolve(
                users.map(
                  ({ id, role = 'user', banned = false, memberRole }) => ({
                    id,
                    role,
                    banned,
                    banExpires: null,
                    members: memberRole ? [{ role: memberRole }] : [],
                  }),
                ),
              ),
          },
        },
      } as unknown as DrizzleDB,
    );

    const rooms = new Set<string>();
    let onAny: (event: unknown, body: unknown) => void = () => {};
    const client = {
      data: {} as { userId?: string; requestedRooms?: Map<string, string> },
      handshake: { headers: {} },
      join: (room: string) => void rooms.add(room),
      leave: (room: string) => void rooms.delete(room),
      onAny: (listener: typeof onAny) => {
        onAny = listener;
      },
    };
    gateway.handleConnection(client as unknown as Socket);

    const arrive = (event: unknown, body: unknown) => onAny(event, body);
    const handle = (event: string, body: object) =>
      event === 'orderMenu'
        ? gateway.findOrderMenu(
            client as unknown as Socket,
            body as { organizationId: string; lang: 'zh-TW' },
          )
        : (
            gateway[event as keyof EventsGateway] as (
              client: Socket,
              body: object,
              i18n: { t: (key: string) => string },
            ) => Promise<unknown>
          ).call(gateway, client as unknown as Socket, body, {
            t: (key) => `translated:${key}`,
          });
    const send = (event: string, body: object) => {
      arrive(event, body);
      return handle(event, body);
    };

    return {
      arrive,
      canRead,
      canReadOrderById,
      client,
      gateway,
      handle,
      isActive,
      rooms,
      send,
      session,
    };
  };

  vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  const tabletJoin = { tabletId: 't1', accessToken: tabletSocketToken('t1') };

  const joins = [
    ['Order', { orderId: 'o1' }, 'order:o1'],
    ['OrdersBoard', { organizationId: 'org' }, 'orders-board:org'],
    ['Waitlist', { organizationId: 'org' }, 'waitlist:org'],
    ['Reservations', { organizationId: 'org' }, 'reservations:org'],
    ['Inventory', { organizationId: 'org' }, 'inventory:org'],
    ['Tablet', tabletJoin, 'tablet:t1'],
    ['MemberBarcode', { userId: 'staff' }, 'member-barcode:staff'],
  ] as const;

  const authorize = ({ canRead, session }: ReturnType<typeof setup>) => {
    session.resolve({
      user: { id: 'staff', twoFactorEnabled: true },
      session: { loginMethod: 'twoFactor' },
    });
    canRead.resolve(true);
  };

  it.each(joins)(
    'join%s 驗證期間收到 leave 時最後不在 room',
    async (name, body, room) => {
      const context = setup();

      const joined = context.send(`join${name}`, body);
      await context.send(`leave${name}`, body);
      authorize(context);

      await expect(joined).resolves.toBe(true);
      expect(context.rooms.has(room)).toBe(false);
    },
  );

  it.each(joins)(
    'leave%s 比之後才到的 join 晚處理時仍留在 room',
    async (name, body, room) => {
      const context = setup();
      authorize(context);

      context.arrive(`leave${name}`, body);
      context.arrive(`join${name}`, body);
      await context.handle(`join${name}`, body);
      await context.handle(`leave${name}`, body);

      expect(context.rooms.has(room)).toBe(true);
    },
  );

  const publicJoins = [
    ['orderMenu', 'leaveOrderMenu', 'org:org'],
    [
      'joinPublicOrdersBoard',
      'leavePublicOrdersBoard',
      'public-orders-board:org',
    ],
    ['joinPublicWaitlist', 'leavePublicWaitlist', 'public-waitlist:org'],
  ] as const;

  it.each(publicJoins)(
    '%s 處理前已收到 leave 時最後不在 room',
    async (join, leave, room) => {
      const context = setup();
      const body = { organizationId: 'org' };

      context.arrive(join, body);
      context.arrive(leave, body);
      await context.handle(join, body);
      await context.handle(leave, body);

      expect(context.rooms.has(room)).toBe(false);
    },
  );

  it.each(publicJoins)(
    '%s 之前緩衝的 leave 較晚處理時仍留在 room',
    async (join, leave, room) => {
      const context = setup();
      const body = { organizationId: 'org' };

      context.arrive(leave, body);
      context.arrive(join, body);
      await context.handle(join, body);
      await context.handle(leave, body);

      expect(context.rooms.has(room)).toBe(true);
    },
  );

  it('公開 room 的請求數達上限後不再加入', async () => {
    const context = setup();

    for (let i = 0; i < 100; i += 1)
      await context.send('joinPublicWaitlist', { organizationId: `o${i}` });
    await context.send('joinPublicOrdersBoard', { organizationId: 'org' });

    expect(context.rooms.size).toBe(100);
    expect(context.rooms.has('public-orders-board:org')).toBe(false);
  });

  const storeJoins = joins.filter(
    ([name]) => !['Order', 'Tablet', 'MemberBarcode'].includes(name),
  );

  const forbidden = {
    status: 403,
    response: {
      error: 'Forbidden',
      code: 'forbidden',
      message: 'translated:common.exceptions.forbidden',
    },
  };

  it.each(storeJoins)(
    'join%s 通過時回 true、加入 room 並記下使用者',
    async (name, body, room) => {
      const context = setup();
      authorize(context);

      await expect(context.send(`join${name}`, body)).resolves.toBe(true);
      expect(context.rooms.has(room)).toBe(true);
      expect(context.client.data.userId).toBe('staff');
    },
  );

  it.each([
    ['不是成員', [{ id: 'staff' }]],
    ['停權的成員', [{ id: 'staff', memberRole: 'owner', banned: true }]],
  ] as const)('%s加入受保護的 room 時丟出已翻譯的 403', async (_, users) => {
    for (const [name, body, room] of storeJoins) {
      const context = setup([...users]);
      authorize(context);

      await expect(context.send(`join${name}`, body)).rejects.toMatchObject(
        forbidden,
      );
      expect(context.rooms.has(room)).toBe(false);
      expect(context.client.data.userId).toBeUndefined();
    }
  });

  it.each(storeJoins)(
    '成員的 session 沒通過兩步驟驗證時 join%s 丟出 twoFactorRequired',
    async (name, body, room) => {
      const context = setup();
      context.session.resolve({
        user: { id: 'staff', twoFactorEnabled: true },
        session: { loginMethod: 'social' },
      });

      await expect(context.send(`join${name}`, body)).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'twoFactorRequired',
          message: 'translated:common.exceptions.twoFactorRequired',
        },
      });
      expect(context.rooms.has(room)).toBe(false);
    },
  );

  it.each(storeJoins)('沒登入時 join%s 丟出 403', async (name, body, room) => {
    const context = setup();
    context.session.resolve(null);

    await expect(context.send(`join${name}`, body)).rejects.toMatchObject(
      forbidden,
    );
    expect(context.rooms.has(room)).toBe(false);
  });

  it.each(storeJoins)(
    '不是成員的平台管理員可以 join%s',
    async (name, body, room) => {
      const context = setup([{ id: 'staff', role: 'admin' }]);
      authorize(context);

      await expect(context.send(`join${name}`, body)).resolves.toBe(true);
      expect(context.rooms.has(room)).toBe(true);
    },
  );

  it('無法讀取的訂單丟出 403 且不加入 room', async () => {
    const context = setup();
    context.session.resolve(null);
    context.canRead.resolve(false);

    await expect(
      context.send('joinOrder', { orderId: 'o1' }),
    ).rejects.toMatchObject(forbidden);
    expect(context.rooms.has('order:o1')).toBe(false);
  });

  it('joinTablet 只接受該平板的 socketToken，且平板未撤銷', async () => {
    const context = setup();
    context.canRead.resolve(true);

    await expect(
      context.send('joinTablet', {
        tabletId: 't2',
        accessToken: tabletJoin.accessToken,
      }),
    ).rejects.toMatchObject(forbidden);
    await expect(
      context.send('joinTablet', { tabletId: 't1' }),
    ).rejects.toMatchObject(forbidden);
    expect(context.isActive).not.toHaveBeenCalled();
    expect(context.rooms.has('tablet:t2')).toBe(false);

    await expect(context.send('joinTablet', tabletJoin)).resolves.toBe(true);
    expect(context.isActive).toHaveBeenCalledExactlyOnceWith('t1');
    expect(context.rooms.has('tablet:t1')).toBe(true);
  });

  it('已撤銷的平板丟出 403 且不加入 room', async () => {
    const context = setup();
    context.canRead.resolve(false);

    await expect(context.send('joinTablet', tabletJoin)).rejects.toMatchObject(
      forbidden,
    );
    expect(context.rooms.has('tablet:t1')).toBe(false);
  });

  it('平板撤銷時推 tabletRevoked 並移出 room', () => {
    const context = setup();
    const emit = vi.fn();
    const socketsLeave = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const inRoom = vi.fn(() => ({ socketsLeave }));
    context.gateway.server = { to, in: inRoom } as unknown as Namespace;

    context.gateway.handleTabletRevoked({ tabletId: 't1' });

    expect(to).toHaveBeenCalledWith('tablet:t1');
    expect(emit).toHaveBeenCalledWith('tabletRevoked', { tabletId: 't1' });
    expect(inRoom).toHaveBeenCalledWith('tablet:t1');
    expect(socketsLeave).toHaveBeenCalledWith('tablet:t1');
  });

  it.each([
    ['沒登入', null],
    ['其他會員', { user: { id: 'other' } }],
  ])('%s不能加入會員條碼的 room', async (_, session) => {
    const context = setup();
    context.session.resolve(session as never);

    await expect(
      context.send('joinMemberBarcode', { userId: 'staff' }),
    ).rejects.toMatchObject(forbidden);
    expect(context.rooms.has('member-barcode:staff')).toBe(false);
  });

  it('條碼使用後只通知該會員的 room', () => {
    const context = setup();
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    context.gateway.server = { to } as unknown as Namespace;

    context.gateway.handleMemberBarcodeUsed({
      nonce: 'nonce',
      organizationName: 'Biru',
      userId: 'staff',
    });

    expect(to).toHaveBeenCalledExactlyOnceWith('member-barcode:staff');
    expect(emit).toHaveBeenCalledExactlyOnceWith('memberBarcodeUsed', {
      nonce: 'nonce',
      organizationName: 'Biru',
    });
  });

  it('離開後再加入時以最後的 join 為準', async () => {
    const context = setup();

    const first = context.send('joinWaitlist', { organizationId: 'org' });
    await context.send('leaveWaitlist', { organizationId: 'org' });
    const second = context.send('joinWaitlist', { organizationId: 'org' });
    authorize(context);
    await Promise.all([first, second]);

    expect(context.rooms.has('waitlist:org')).toBe(true);
  });

  it.each([
    ['joinOrder', { orderId: { toString: 1 } }],
    ['joinOrder', { orderId: 'o1', accessToken: { toString: 1 } }],
    ['joinWaitlist', { organizationId: { toString: 1 } }],
    ['joinInventory', { organizationId: 5 }],
    ['joinOrder', { orderId: 'o'.repeat(65) }],
    ['joinOrder', { orderId: 'o1', accessToken: 't'.repeat(65) }],
    ['joinWaitlist', { organizationId: 'o'.repeat(65) }],
    ['orderMenu', { organizationId: 'o'.repeat(65) }],
    ['joinPublicWaitlist', { organizationId: 5 }],
    ['leaveOrdersBoard', null],
    ['joinOrdersBoard', 'org'],
    [{ toString: 1 }, { organizationId: 'org' }],
  ])('不合法的 %s 訊息不拋出也不記錄', (event, body) => {
    const { arrive, client } = setup();

    expect(() => arrive(event, body)).not.toThrow();
    expect(client.data.requestedRooms?.size ?? 0).toBe(0);
  });

  it.each(storeJoins)(
    'join%s 被拒後清掉該 room 的加入意圖',
    async (name, body) => {
      const context = setup([{ id: 'staff' }]);
      authorize(context);

      await expect(context.send(`join${name}`, body)).rejects.toMatchObject(
        forbidden,
      );

      expect(context.client.data.requestedRooms?.size).toBe(0);
    },
  );

  it('有效的 join 較晚完成時，不因之後無效的 join 而加入', async () => {
    const context = setup();
    context.session.resolve(null);
    const valid = deferred<boolean>();
    context.canReadOrderById.mockImplementation((_, __, accessToken) =>
      accessToken === 'valid' ? valid.promise : Promise.resolve(false),
    );

    const first = context.send('joinOrder', {
      orderId: 'o1',
      accessToken: 'valid',
    });
    await context.send('leaveOrder', { orderId: 'o1' });
    await expect(
      context.send('joinOrder', { orderId: 'o1', accessToken: 'stale' }),
    ).rejects.toMatchObject(forbidden);
    valid.resolve(true);
    await first;

    expect(context.rooms.has('order:o1')).toBe(false);
    expect(context.client.data.requestedRooms?.size).toBe(0);
  });

  it('已加入後收到 leave 與無效的 join，最後不在 room', async () => {
    const context = setup();
    context.session.resolve(null);
    context.canReadOrderById.mockImplementation((_, __, accessToken) =>
      Promise.resolve(accessToken === 'valid'),
    );

    await context.send('joinOrder', { orderId: 'o1', accessToken: 'valid' });
    context.arrive('leaveOrder', { orderId: 'o1' });
    await expect(
      context.send('joinOrder', { orderId: 'o1', accessToken: 'stale' }),
    ).rejects.toMatchObject(forbidden);
    await context.handle('leaveOrder', { orderId: 'o1' });

    expect(context.rooms.has('order:o1')).toBe(false);
  });

  it('每個 socket 最多記錄 100 個 room 的加入意圖', async () => {
    const context = setup();
    authorize(context);

    for (let i = 0; i < 100; i++)
      context.arrive('joinOrder', { orderId: `o${i}` });
    await context.send('joinOrder', { orderId: 'extra' });
    await context.send('joinOrder', { orderId: 'o0' });

    expect(context.client.data.requestedRooms?.size).toBe(100);
    expect(context.rooms.has('order:extra')).toBe(false);
    expect(context.rooms.has('order:o0')).toBe(true);
  });

  it.each([null, undefined])(
    'accessToken 為 %s 的 joinOrder 通過時加入 room',
    async (accessToken) => {
      const context = setup();
      authorize(context);

      await expect(
        context.send('joinOrder', { orderId: 'o1', accessToken }),
      ).resolves.toBe(true);
      expect(context.rooms.has('order:o1')).toBe(true);
      expect(context.canReadOrderById).toHaveBeenCalledWith(
        'o1',
        { id: 'staff', role: undefined, hasTwoFactorSession: true },
        null,
      );
    },
  );

  it('accessToken 為 null 時加入後送 leave，最後不在 room', async () => {
    const context = setup();
    authorize(context);

    await context.send('joinOrder', { orderId: 'o1', accessToken: null });
    await context.send('leaveOrder', { orderId: 'o1', accessToken: null });

    expect(context.rooms.has('order:o1')).toBe(false);
  });

  it.each(joins.filter(([name]) => name !== 'Tablet'))(
    'join%s 驗證拋出時先清掉意圖再拋出原錯誤',
    async (name, body, room) => {
      const context = setup();
      context.session.resolve(Promise.reject(new Error('db down')) as never);

      await expect(context.send(`join${name}`, body)).rejects.toThrow(
        'db down',
      );
      expect(context.rooms.has(room)).toBe(false);
      expect(context.client.data.requestedRooms?.size).toBe(0);
    },
  );
});

describe('EventsGateway shared carts', () => {
  type Cart = { participantId: string; sharedCartId: string };

  const setup = (carts: Cart[] = [], live: string[] = []) => {
    const socketCartsOf = vi.fn(
      (_organizationId: string, _token: string): Promise<Cart[]> =>
        Promise.resolve(carts),
    );
    const liveParticipantIdsOf = vi.fn(() => Promise.resolve(new Set(live)));
    const gateway = new EventsGateway(
      {} as AuthService<Auth>,
      {} as PublicMenusService,
      {} as OrdersService,
      {} as PrepEstimateService,
      {} as WaitlistService,
      {
        liveParticipantIdsOf,
        socketCartsOf,
      } as unknown as SharedCartsService,
      {} as TabletsService,
      {} as DrizzleDB,
    );

    const rooms = new Map<string, Set<string>>();
    const received = new Map<string, unknown[][]>();
    const sockets = new Map<string, { data: object }>();
    gateway.server = {
      in: (room: string) => ({
        fetchSockets: () =>
          Promise.resolve(
            [...(rooms.get(room) ?? [])].map((id) => ({
              id,
              data: sockets.get(id)!.data,
              leave: (left: string) => rooms.get(left)?.delete(id),
            })),
          ),
      }),
      to: (room: string) => ({
        emit: (...args: unknown[]) => {
          for (const id of rooms.get(room) ?? [])
            received.set(id, [...(received.get(id) ?? []), args]);
        },
      }),
    } as unknown as Namespace;

    const connect = (id: string, accessToken = 'token') => {
      let onAny: (event: unknown, body: unknown) => void = () => {};
      const client = {
        id,
        data: {},
        join: (joined: string | string[]) => {
          for (const room of [joined].flat())
            rooms.set(room, (rooms.get(room) ?? new Set()).add(id));
        },
        leave: (left: string) => void rooms.get(left)?.delete(id),
        onAny: (listener: typeof onAny) => {
          onAny = listener;
        },
      };
      sockets.set(id, client);
      gateway.handleConnection(client as unknown as Socket);
      const send = (event: 'joinSharedCart' | 'leaveSharedCart') => {
        const body = { accessToken, organizationId: 'org' };
        onAny(event, body);
        return gateway[event](client as unknown as Socket, body, {
          t: (key: string) => `translated:${key}`,
        } as never);
      };
      return { client, send };
    };

    const inRoom = (sharedCartId: string) => [
      ...(rooms.get(`shared-cart:${sharedCartId}`) ?? []),
    ];
    const receivedBy = (id: string) => received.get(id) ?? [];

    return {
      connect,
      gateway,
      inRoom,
      liveParticipantIdsOf,
      receivedBy,
      socketCartsOf,
    };
  };

  const forbidden = {
    status: 403,
    response: {
      error: 'Forbidden',
      code: 'forbidden',
      message: 'translated:common.exceptions.forbidden',
    },
  };

  it('joinSharedCart 以 socketToken 加入裝置已加入與申請中的群組', async () => {
    const context = setup([
      { participantId: 'p1', sharedCartId: 'joined' },
      { participantId: 'p2', sharedCartId: 'pending' },
    ]);
    const { send } = context.connect('a', 'signed');

    await expect(send('joinSharedCart')).resolves.toBe(true);

    expect(context.socketCartsOf).toHaveBeenCalledWith('org', 'signed');
    expect(context.inRoom('joined')).toEqual(['a']);
    expect(context.inRoom('pending')).toEqual(['a']);
  });

  it('token 無效或不在任何群組時丟出已翻譯的 403', async () => {
    const context = setup();
    const { client, send } = context.connect('a', 'forged');

    await expect(send('joinSharedCart')).rejects.toMatchObject(forbidden);
    expect(context.socketCartsOf).toHaveBeenCalledWith('org', 'forged');
    expect(
      (client.data as { requestedRooms?: Map<string, string> }).requestedRooms
        ?.size,
    ).toBe(0);
  });

  it('再次加入時離開已不在的群組，leaveSharedCart 離開全部', async () => {
    const context = setup([{ participantId: 'p1', sharedCartId: 'old' }]);
    const { send } = context.connect('a');
    await send('joinSharedCart');

    context.socketCartsOf.mockResolvedValueOnce([
      { participantId: 'p2', sharedCartId: 'new' },
    ]);
    await send('joinSharedCart');
    expect(context.inRoom('old')).toEqual([]);
    expect(context.inRoom('new')).toEqual(['a']);

    await send('leaveSharedCart');
    expect(context.inRoom('new')).toEqual([]);
  });

  it('較早的 joinSharedCart 較晚完成時不蓋掉較新的結果', async () => {
    const context = setup();
    let resolveOlder: (carts: Cart[]) => void = () => {};
    context.socketCartsOf
      .mockReturnValueOnce(
        new Promise<Cart[]>((resolve) => {
          resolveOlder = resolve;
        }),
      )
      .mockResolvedValueOnce([
        { participantId: 'p1', sharedCartId: 'joined' },
        { participantId: 'p2', sharedCartId: 'pending' },
      ]);
    const { send } = context.connect('a');

    const older = send('joinSharedCart');
    await expect(send('joinSharedCart')).resolves.toBe(true);
    resolveOlder([{ participantId: 'p1', sharedCartId: 'joined' }]);
    await expect(older).resolves.toBe(true);

    expect(context.inRoom('joined')).toEqual(['a']);
    expect(context.inRoom('pending')).toEqual(['a']);
  });

  it('較早的 joinSharedCart 較晚被拒時不離開較新的群組', async () => {
    const context = setup();
    let resolveOlder: (carts: Cart[]) => void = () => {};
    context.socketCartsOf
      .mockReturnValueOnce(
        new Promise<Cart[]>((resolve) => {
          resolveOlder = resolve;
        }),
      )
      .mockResolvedValueOnce([{ participantId: 'p1', sharedCartId: 'cart' }]);
    const { send } = context.connect('a');

    const older = send('joinSharedCart');
    await send('joinSharedCart');
    resolveOlder([]);
    await expect(older).rejects.toMatchObject(forbidden);

    expect(context.inRoom('cart')).toEqual(['a']);
    await send('leaveSharedCart');
    expect(context.inRoom('cart')).toEqual([]);
  });

  it('驗證期間收到 leaveSharedCart 時最後不在群組', async () => {
    const context = setup([{ participantId: 'p1', sharedCartId: 'cart' }]);
    const { send } = context.connect('a');

    const joined = send('joinSharedCart');
    await send('leaveSharedCart');

    await expect(joined).resolves.toBe(true);
    expect(context.inRoom('cart')).toEqual([]);
  });

  it('群組更新推給 room 裡每個 socket，再移出已不屬於群組的', async () => {
    const context = setup([], ['stay']);
    context.socketCartsOf.mockResolvedValueOnce([
      { participantId: 'stay', sharedCartId: 'cart' },
    ]);
    await context.connect('a').send('joinSharedCart');
    context.socketCartsOf.mockResolvedValueOnce([
      { participantId: 'removed', sharedCartId: 'cart' },
    ]);
    await context.connect('b').send('joinSharedCart');

    await context.gateway.handleSharedCartUpdated({ sharedCartId: 'cart' });
    await context.gateway.handleSharedCartUpdated({ sharedCartId: 'cart' });

    expect(context.liveParticipantIdsOf).toHaveBeenCalledWith('cart');
    expect(context.receivedBy('a')).toEqual([
      ['sharedCartUpdated'],
      ['sharedCartUpdated'],
    ]);
    expect(context.receivedBy('b')).toEqual([['sharedCartUpdated']]);
    expect(context.inRoom('cart')).toEqual(['a']);
  });

  it('room 沒人時不查詢參與者', async () => {
    const context = setup();

    await context.gateway.handleSharedCartUpdated({ sharedCartId: 'cart' });

    expect(context.liveParticipantIdsOf).not.toHaveBeenCalled();
  });

  it('查詢參與者失敗時只記錄錯誤，不拋出', async () => {
    const context = setup([{ participantId: 'p1', sharedCartId: 'cart' }]);
    await context.connect('a').send('joinSharedCart');
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    context.liveParticipantIdsOf.mockRejectedValueOnce(new Error('db down'));

    await expect(
      context.gateway.handleSharedCartUpdated({ sharedCartId: 'cart' }),
    ).resolves.toBeUndefined();

    expect(context.receivedBy('a')).toEqual([['sharedCartUpdated']]);
    expect(logError).toHaveBeenCalledOnce();
    logError.mockRestore();
  });
});
