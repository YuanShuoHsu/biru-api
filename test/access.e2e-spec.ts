import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { PGlite } from '@electric-sql/pglite';
import cookieParser from 'cookie-parser';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { AppModule } from '../src/app.module.js';
import { isAuthorized } from '../src/auth/permissions.js';
import { AdminGuard } from '../src/common/guards/admin.guard.js';
import { db } from '../src/db/index.js';
import type { MemberRole } from '../src/db/schema/organizations.js';
import { ImageStorageService } from '../src/images/image-storage.service.js';
import type { OrganizationParam } from '../src/menus/decorators/roles.decorator.js';
import { TabletDeviceGuard } from '../src/tablets/tablet-device.guard.js';

import { loadRoutes, type Route } from './api-routes.js';
import { E2E_ENV } from './e2e-env.js';
import { FakeImageStorageService } from './fake-image-storage.js';

await vi.hoisted(async () => {
  const { E2E_ENV } = await import('./e2e-env.js');
  // 沒設 client IP 來源時不限流，才能連續呼叫所有端點
  Object.assign(process.env, E2E_ENV, {
    CLIENT_IP_HEADER: '',
    TRUSTED_PROXIES: '',
  });
});

vi.mock('../src/db/index.js', async () => {
  const { drizzle } = await import('drizzle-orm/pglite');
  const { createPGlite } = await import('./pglite.js');
  const schema = await import('../src/db/schema/index.js');

  return { db: drizzle(createPGlite(), { schema }) };
});

// biru 店的店主、副店長與兩位店員，cafe 店的店主，以及不屬於任何門市的顧客
const USERS = [
  'platform',
  'owner',
  'admin',
  'amy',
  'bob',
  'rival',
  'cat',
] as const;
type Caller = (typeof USERS)[number] | 'anonymous';

const BIRU_IDS: Record<OrganizationParam, string> = {
  catalogItemComboGroupId: 'biru-combo-group',
  catalogItemId: 'biru-item',
  catalogModifierGroupId: 'biru-modifier-group',
  catalogModifierId: 'biru-modifier',
  catalogSectionId: 'biru-section',
  ingredientId: 'biru-ingredient',
  menuId: 'biru-menu',
  menuItemId: 'biru-menu-item',
  offerId: 'biru-offer',
  organizationId: 'biru',
  organizationSlug: 'biru',
  recipeId: 'biru-recipe',
  supplierId: 'biru-supplier',
};

const NAME = `'{"zh-TW":"Biru"}'`;

const SEED = `
  insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
  values
    ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
    ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路二段');
  insert into organization_qr_secret (organization_id, secret) select id, 'qr-secret' from organization;
  insert into "user" (id, name, first_name, email, email_verified, role, two_factor_enabled)
  select id, id, id, id || '@example.com', true, case id when 'platform' then 'admin' else 'user' end, id <> 'cat'
  from unnest(array[${USERS.map((id) => `'${id}'`).join()}]) as id;
  insert into session (id, token, user_id, expires_at, created_at, updated_at, login_method)
  select id, 'token-' || id, id, now() + interval '1 day', now(), now(), case id when 'cat' then 'password' else 'twoFactor' end
  from "user";
  insert into member (id, organization_id, user_id, role, created_at) values
    ('m-owner', 'biru', 'owner', 'owner', now()),
    ('m-admin', 'biru', 'admin', 'admin', now()),
    ('m-amy', 'biru', 'amy', 'member', now()),
    ('m-bob', 'biru', 'bob', 'member', now()),
    ('m-rival', 'cafe', 'rival', 'owner', now());

  insert into menu (id, organization_id, name) values ('biru-menu', 'biru', ${NAME});
  insert into catalog_section (id, name, owner_organization_id) values ('biru-section', ${NAME}, 'biru');
  insert into catalog_item (id, name, owner_organization_id) values ('biru-item', ${NAME}, 'biru');
  insert into catalog_item_combo_group (id, catalog_item_id, display_name) values ('biru-combo-group', 'biru-item', ${NAME});
  insert into catalog_modifier_group (id, display_name, owner_organization_id) values ('biru-modifier-group', ${NAME}, 'biru');
  insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('biru-modifier', 'biru-modifier-group', ${NAME});
  insert into menu_item (id, menu_id, catalog_item_id) values ('biru-menu-item', 'biru-menu', 'biru-item');
  insert into offer (id, menu_item_id) values ('biru-offer', 'biru-menu-item');
  insert into ingredient (id, name, organization_id, unit_code) values ('biru-ingredient', ${NAME}, 'biru', 'GRM');
  insert into supplier (id, name, organization_id) values ('biru-supplier', 'Biru', 'biru');
  insert into recipe (id, name, organization_id) values ('biru-recipe', ${NAME}, 'biru');
`;

// 讓班要求 UUID，其餘 id 都以 private- 開頭
const BOB_SHIFT = '6f1c2b7e-3d1a-4c55-9a0e-2b8f5d7c9e10';

// bob 的個人資料；訂單與訂位在 cafe 店，biru 的同事看不到
const BOB_DATA = `
  insert into attendance_settings (organization_id, latitude, longitude, radius_meters, allowed_ips) values ('biru', 25, 121, 100, '{}');
  insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date) values
    ('amy', 'biru', 'amy', '2025-01-01T00:00:00+08:00', '1990-01-01'),
    ('bob', 'biru', 'bob', '2025-01-01T00:00:00+08:00', '1990-01-01');
  insert into attendance_leave_type (id, organization_id, name, statutory_kind, paid_percent, requires_balance)
  values ('birthday', 'biru', '生日假', 'custom', 100, true);
  insert into attendance_leave_balance (id, organization_id, employee_id, leave_type_id, year, granted_minutes)
  values ('private-balance', 'biru', 'bob', 'birthday', extract(year from now()), 480);
  insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at)
  values ('${BOB_SHIFT}', 'biru', 'bob', now() + interval '3 days', now() + interval '3 days 8 hours');
  insert into attendance_request (id, organization_id, employee_id, kind, starts_at, ends_at, reason)
  values ('private-request', 'biru', 'bob', 'leave', now() + interval '5 days', now() + interval '5 days 8 hours', '家裡有事');
  insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, snapshot, reason, idempotency_key, created_by, paid_on)
  values ('private-payslip', 'biru', 'bob', 'bob', '2026-01', 'published', '{"deductionCents":"0","grossCents":"5000000","lines":[],"netCents":"5000000","terms":{}}', 'initial', 'key', 'owner', '2026-02-05');

  insert into dining_table (id, organization_id, table_number, min_party_size, max_party_size) values ('table', 'cafe', 1, 1, 4);
  insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size)
  values ('private-reservation', 'cafe', 'bob', (now() + interval '3 days')::date, now() + interval '3 days', now() + interval '3 days 2 hours', 2);
  insert into coupon (id, code, discount_type, discount_value) values ('private-coupon', 'PRIVATE', 'fixed', 10);
  insert into user_coupon (id, coupon_id, source, user_id) values ('private-user-coupon', 'private-coupon', 'granted', 'bob');
  insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id, payment_date)
  values ('private-order', '{"name":"bob","telephone":"0912345678"}', 'pickup', '1', 'OrderDelivered', 'Cash', 'cafe', 100, 'bob', now());
  insert into point_transaction (id, user_id, points, type, order_id) values ('private-points', 'bob', 5, 'earn', 'private-order');
`;

const sessionCookie = (caller: Caller) => {
  const token = `token-${caller}`;
  const signature = createHmac('sha256', E2E_ENV.BETTER_AUTH_SECRET)
    .update(token)
    .digest('base64');

  return `${process.env.COOKIE_PREFIX || 'better-auth'}.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};

describe('每種身分實際呼叫 API（e2e）', () => {
  const pglite = db as unknown as PgliteDatabase & { $client: PGlite };
  let app: INestApplication<App>;
  let routes: Route[];

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('e2e must not call out')),
    );
    await migrate(pglite, { migrationsFolder: './drizzle' });
    await pglite.$client.exec(SEED);
    await pglite.$client.exec(BOB_DATA);

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ImageStorageService)
      .useClass(FakeImageStorageService)
      .compile();
    app = moduleFixture.createNestApplication({
      bodyParser: false,
      logger: false,
    });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();

    routes = await loadRoutes();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pglite.$client.close();
    vi.unstubAllGlobals();
  });

  const call = (
    caller: Caller,
    method: string,
    path: string,
    body?: object,
  ) => {
    const test = request(app.getHttpServer())[method.toLowerCase() as 'get'](
      `/api${path}`,
    );
    if (caller !== 'anonymous') test.set('cookie', sessionCookie(caller));

    return body ? test.send(body) : test;
  };

  const callRoute = (
    caller: Caller,
    { key }: Route,
    params: Record<string, string> = BIRU_IDS,
  ) => {
    const [method, path] = key.split(' ');

    return call(
      caller,
      method === 'ALL' ? 'POST' : method,
      path.replace(/:(\w+)/g, (_, name: string) => params[name] ?? 'missing'),
    );
  };

  const statusesOf = async (caller: Caller, targets: Route[]) => {
    const statuses: [string, number][] = [];
    for (const route of targets)
      statuses.push([route.key, (await callRoute(caller, route)).status]);

    return statuses;
  };

  const expectRefused = async (
    caller: Caller,
    targets: Route[],
    allowed = [403],
  ) => {
    expect(targets).not.toEqual([]);
    expect(
      (await statusesOf(caller, targets)).filter(
        ([, status]) => !allowed.includes(status),
      ),
    ).toEqual([]);
  };

  const isPlatformOnly = ({ guards }: Route) => guards.includes(AdminGuard);
  const isStoreRoute = (route: Route) =>
    !!route.required && !isPlatformOnly(route);
  const isAbove = (role: MemberRole) => (route: Route) =>
    isPlatformOnly(route) ||
    (!!route.required?.action && !isAuthorized(role, route.required.action));

  it('沒登入的人只能呼叫公開的端點', async () => {
    await expectRefused(
      'anonymous',
      routes.filter(
        (route) =>
          !route.isPublic ||
          route.required ||
          isPlatformOnly(route) ||
          route.guards.includes(TabletDeviceGuard),
      ),
      [401, 403],
    );
  }, 120_000);

  it('顧客不能呼叫任何門市或平台的端點', async () => {
    await expectRefused(
      'cat',
      routes.filter((route) => route.required || isPlatformOnly(route)),
    );
  }, 120_000);

  it('別家店的店主不能呼叫這家店的端點', async () => {
    await expectRefused('rival', routes.filter(isStoreRoute));
  }, 120_000);

  it.each([
    ['amy', 'member'],
    ['admin', 'admin'],
    ['owner', 'owner'],
  ] as const)(
    '%s（%s）不能呼叫權限不夠的端點',
    async (caller, role) => {
      await expectRefused(caller, routes.filter(isAbove(role)));
    },
    120_000,
  );

  it('店主讀得到自己店裡的端點，不是所有人都被擋下', async () => {
    const statuses = await statusesOf(
      'owner',
      routes.filter(
        (route) =>
          isStoreRoute(route) &&
          route.required?.action &&
          route.key.startsWith('GET '),
      ),
    );

    expect(statuses).not.toEqual([]);
    expect(
      statuses.filter(([, status]) => [401, 403].includes(status)),
    ).toEqual([]);
  }, 120_000);

  describe('別人的個人資料', () => {
    const PRIVATE_IDS = {
      ...BIRU_IDS,
      id: 'private-request',
      orderId: 'private-order',
      organizationId: 'cafe',
      reservationId: 'private-reservation',
    };

    // 登入即可或任何店員都能讀的端點，由 service 只回本人的資料
    const personalReads = () =>
      routes.filter(
        (route) =>
          route.key.startsWith('GET ') &&
          !isPlatformOnly(route) &&
          !route.required?.action &&
          !route.guards.includes(TabletDeviceGuard),
      );

    const routesShowingBob = async (caller: Caller) => {
      const shown: string[] = [];
      for (const route of personalReads())
        for (const store of ['biru', 'cafe']) {
          const { text } = await callRoute(caller, route, {
            ...PRIVATE_IDS,
            organizationId: store,
            organizationSlug: store,
          });
          if (
            [BOB_SHIFT, 'private-'].some((id) => text?.includes(id)) &&
            !shown.includes(route.key)
          )
            shown.push(route.key);
        }

      return shown.sort();
    };

    it.each([
      [
        'bob',
        [
          'GET /organizations/:organizationSlug/attendance/me/leave-balances',
          'GET /organizations/:organizationSlug/attendance/me/requests',
          'GET /organizations/:organizationSlug/attendance/me/shifts',
          'GET /organizations/:organizationSlug/coupons/available',
          'GET /organizations/:organizationSlug/coupons/mine',
          'GET /organizations/:organizationSlug/orders/:orderId',
          'GET /organizations/:organizationSlug/payroll/me/statements',
          'GET /organizations/:organizationSlug/reservations/:reservationId',
          'GET /users/me/coupons',
          'GET /users/me/orders',
          'GET /users/me/points',
          'GET /users/me/reservations',
        ],
      ],
      ['amy', []],
      ['cat', []],
      ['anonymous', []],
      // 接單的門市看得到訂單
      ['rival', ['GET /organizations/:organizationSlug/orders/:orderId']],
    ] as const)(
      'bob 的資料，%s 看得到的只有列出的端點',
      async (caller, expected) => {
        expect(await routesShowingBob(caller)).toEqual(expected);
      },
      120_000,
    );

    const attendance = '/organizations/biru/attendance';
    const reservation = '/organizations/cafe/reservations/private-reservation';
    const order = '/organizations/cafe/orders/private-order';
    const WRITES = [
      ['PUT', `${order}/review`, { rating: 1 }],
      ['PATCH', reservation, { note: '改備註' }],
      ['POST', `${reservation}/cancel`, {}],
      [
        'POST',
        `${attendance}/shift-releases`,
        { reason: '有事', shiftId: BOB_SHIFT },
      ],
      ['PATCH', `${attendance}/requests/private-request/withdraw`, {}],
    ] as const;

    const storedRows = async () => {
      const rows: unknown[] = [];
      for (const table of [
        'attendance_request',
        'attendance_shift',
        'order_review',
        'reservation',
      ])
        rows.push(
          (await pglite.$client.query(`select * from ${table} order by id`))
            .rows,
        );

      return rows;
    };

    it.each(['amy', 'cat', 'anonymous'] as const)(
      '%s 不能改 bob 的資料',
      async (caller) => {
        const before = await storedRows();
        for (const [method, path, body] of WRITES)
          expect([401, 403, 404], `${method} ${path}`).toContain(
            (await call(caller, method, path, body)).status,
          );

        expect(await storedRows()).toEqual(before);
      },
    );

    it('同樣的請求由 bob 自己送出都會成功', async () => {
      for (const [method, path, body] of WRITES) {
        const response = await call('bob', method, path, body);
        expect(response.status, `${path} ${response.text}`).toBeLessThan(300);
      }
    });
  });
});
