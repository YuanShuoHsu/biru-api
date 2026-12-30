import { HttpService } from '@nestjs/axios';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { PGlite } from '@electric-sql/pglite';
import cookieParser from 'cookie-parser';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { of } from 'rxjs';
import request from 'supertest';
import { App } from 'supertest/types.js';

import { AppModule } from '../src/app.module.js';
import { siteCookieName } from '../src/common/utils/cookies.js';
import { db } from '../src/db/index.js';
import { ECPAY_TRADE_STATUS } from '../src/ecpay/dto/query-trade-info-ecpay.dto.js';
import { ECPAY_PAYMENT_ROUTES } from '../src/ecpay/ecpay-payment-routes.js';
import { EcpayBaseService } from '../src/ecpay/services/ecpay-base.service.js';
import { EcpayUnpaidOrderReconcileService } from '../src/ecpay/services/ecpay-unpaid-order-reconcile.service.js';
import {
  decodeUrlEncoded,
  decryptData,
  encryptData,
} from '../src/ecpay/utils/ecpay.js';
import { ImageStorageService } from '../src/images/image-storage.service.js';
import {
  issueOrderQrSession,
  ORDER_QR_SESSION_COOKIE,
} from '../src/orders/order-qr-token.js';

import {
  FakeImageStorageService,
  storedImageUrl,
} from './fake-image-storage.js';

vi.hoisted(() => {
  Object.assign(process.env, {
    BETTER_AUTH_SECRET: 'e2e-secret-e2e-secret-e2e-secret',
    BETTER_AUTH_URL: 'http://localhost:3001',
    DATABASE_URL: 'postgres://e2e.invalid:5432/e2e',
    ECPAY_BASE_HASH_IV: 'e2e-base-hash-iv',
    ECPAY_BASE_HASH_KEY: 'e2e-base-hashkey',
    ECPAY_BASE_MERCHANT_ID: 'e2e',
    ECPAY_BASE_RETURN_URL: 'http://localhost:3001/api/ecpay/return',
    ECPAY_INVOICE_HASH_IV: 'e2e',
    ECPAY_INVOICE_HASH_KEY: 'e2e',
    ECPAY_INVOICE_MERCHANT_ID: 'e2e',
    ECPAY_OPERATION_MODE: 'Test',
    FALLBACK_LANGUAGE: 'zh-TW',
    FIELD_ENCRYPTION_KEYS: `v2:${Buffer.alloc(32, 2).toString('base64')}`,
    GOOGLE_CLIENT_ID: 'e2e',
    GOOGLE_CLIENT_SECRET: 'e2e',
    MAIL_HOST: 'smtp.e2e.invalid',
    MAIL_PASS: 'e2e',
    MAIL_USER: 'e2e@e2e.invalid',
    NEXT_ADMIN_URL: 'http://localhost:3002',
    NEXT_URL: 'http://localhost:3000',
    S3_ACCESS_KEY_ID: 'e2e',
    S3_BUCKET: 'e2e',
    S3_ENDPOINT: 'https://s3.e2e.invalid',
    S3_PUBLIC_URL: 'https://images.e2e.invalid',
    S3_REGION: 'e2e',
    S3_SECRET_ACCESS_KEY: 'e2e',
  });
});

vi.mock('../src/db/index.js', async () => {
  const { drizzle } = await import('drizzle-orm/pglite');
  const { createPGlite } = await import('./pglite.js');
  const schema = await import('../src/db/schema/index.js');

  return { db: drizzle(createPGlite(), { schema }) };
});

describe('App (e2e)', () => {
  const pglite = db as unknown as PgliteDatabase & { $client: PGlite };
  let app: INestApplication<App>;

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('e2e must not call out')),
    );
    await migrate(pglite, { migrationsFolder: './drizzle' });

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ImageStorageService)
      .useClass(FakeImageStorageService)
      .compile();

    app = moduleFixture.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pglite.$client.close();
    vi.unstubAllGlobals();
  });

  it('匿名可讀取上架中的橫幅', () =>
    request(app.getHttpServer()).get('/api/banners/active').expect(200, []));

  it('未登入不能讀取使用者清單', () =>
    request(app.getHttpServer()).get('/api/users/list').expect(401));

  it.each([
    ['get', '/api/users'],
    ['get', '/api/users/user-1'],
    ['patch', '/api/users/user-1'],
    ['delete', '/api/users/user-1'],
    ['get', '/api/users/user-1/image/0123456789abcdef.png'],
    ['get', '/api/images/banner/banner-1/0123456789abcdef.png'],
  ] as const)('已移除的 %s %s 回 404', async (method, path) => {
    await request(app.getHttpServer())[method](path).expect(404);
  });

  it('已移除的 /api/hello 回 404', () =>
    request(app.getHttpServer()).get('/api/hello').expect(404));

  it('量化是獨立的程式，點餐 API 沒有它的路由', () =>
    request(app.getHttpServer()).get('/api/quant/markets').expect(404));

  it('註冊時帶的頭像經替身的儲存空間轉存成網址', async () => {
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    const { body } = await request(app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .set('origin', 'http://localhost:3000')
      .send({
        email: 'avatar@e2e.invalid',
        firstName: 'Ann',
        image,
        name: 'Ann',
        password: 'password-1234',
      })
      .expect(200);

    expect(body).toMatchObject({
      user: { image: storedImageUrl('user', image) },
    });
  });

  it('匿名可讀取健康檢查', () =>
    request(app.getHttpServer()).get('/api/health').expect(200));

  describe('共享點餐單', () => {
    beforeAll(async () => {
      await pglite.$client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('shared-cart-org', 'Biru', 'shared-cart-store', now(), 'TW', '桃園市', '大園區', '中正東路一段'), ('shared-cart-org-b', 'Biru B', 'shared-cart-store-b', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      );
      await pglite.$client.query(
        `insert into organization_qr_secret (organization_id, secret) select id, 'qr-secret' from organization`,
      );
    });

    const base = '/api/organizations/shared-cart-store/shared-carts';
    const baseB = '/api/organizations/shared-cart-store-b/shared-carts';
    const setCookies = (response: request.Response) =>
      ([] as string[]).concat(response.headers['set-cookie'] ?? []);
    const participantSetCookie = (response: request.Response) =>
      setCookies(response).find((cookie) =>
        cookie.startsWith(siteCookieName('biru_shared_cart_participant_v2_')),
      );
    const participantCookie = (response: request.Response) =>
      participantSetCookie(response)?.split(';')[0];

    it('自取不需 QR code 即可發起，另一支手機以單號加入，離開後單號失效', async () => {
      const server = app.getHttpServer();
      const created = await request(server)
        .post(base)
        .set('content-type', 'application/json')
        .send({ avatar: 'cat', mode: 'pickup', nickname: '小明' })
        .expect(201);
      const host = participantCookie(created)!;
      expect(host).toBeDefined();
      expect(participantSetCookie(created)).not.toMatch(/expires|max-age/i);
      expect(created.body).toMatchObject({
        code: expect.stringMatching(/^\d{4}$/),
        participants: [{ avatar: 'cat', isMe: true, nickname: '小明' }],
      });

      const joined = await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .send({ code: created.body.code, mode: 'pickup' })
        .expect(200);
      const guest = participantCookie(joined)!;
      expect(joined.body).toMatchObject({
        items: [],
        me: { status: 'pending' },
        participants: [],
        requests: [],
      });

      const pending = await request(server)
        .get(`${base}/current`)
        .set('cookie', host)
        .expect(200);
      expect(pending.body.requests).toEqual([
        expect.objectContaining({ id: joined.body.me.id }),
      ]);
      await request(server)
        .post(`${base}/current/requests/${joined.body.me.id}/approve`)
        .set('cookie', guest)
        .expect(403);
      await request(server)
        .post(`${base}/current/requests/${joined.body.me.id}/approve`)
        .set('cookie', host)
        .expect(200);
      await request(server)
        .post(`${base}/current/requests/${joined.body.me.id}/approve`)
        .set('cookie', host)
        .expect(404);

      const approved = await request(server)
        .get(`${base}/current`)
        .set('cookie', guest)
        .expect(200);
      expect(approved.body).toMatchObject({
        me: { status: 'active' },
        participants: [{ isMe: false, nickname: '小明' }, { isMe: true }],
      });

      await request(server)
        .delete(`${base}/current/me`)
        .set('cookie', guest)
        .expect(204);
      const current = await request(server)
        .get(`${base}/current`)
        .set('cookie', host)
        .expect(200);
      expect(current.body.participants).toEqual([
        expect.objectContaining({ isMe: true, nickname: '小明' }),
      ]);

      await request(server)
        .delete(`${base}/current/me`)
        .set('cookie', host)
        .expect(204);
      await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .send({ code: created.body.code, mode: 'pickup' })
        .expect(404);
    });

    it('拒絕加入請求後對方看不到單，可再送一次', async () => {
      const server = app.getHttpServer();
      const created = await request(server)
        .post(base)
        .set('content-type', 'application/json')
        .send({ mode: 'pickup' })
        .expect(201);
      const host = participantCookie(created)!;
      const joined = await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .send({ code: created.body.code, mode: 'pickup' })
        .expect(200);
      const guest = participantCookie(joined)!;

      const rejected = await request(server)
        .delete(`${base}/current/requests/${joined.body.me.id}`)
        .set('cookie', host)
        .expect(200);
      expect(rejected.body.requests).toEqual([]);
      expect(rejected.body.code).not.toBe(created.body.code);
      await request(server)
        .get(`${base}/current`)
        .set('cookie', guest)
        .expect(404);
      await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .set('cookie', guest)
        .send({ code: created.body.code, mode: 'pickup' })
        .expect(404);
      await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .set('cookie', guest)
        .send({ code: rejected.body.code, mode: 'pickup' })
        .expect(200)
        .expect(({ body }) => expect(body.me.status).toBe('pending'));
    });

    it('已加入的人送出另一張單的請求後仍留在原單，被允許時才移過去', async () => {
      const server = app.getHttpServer();
      const start = () =>
        request(server)
          .post(base)
          .set('content-type', 'application/json')
          .send({ mode: 'pickup' })
          .expect(201);
      const first = await start();
      const second = await start();
      const firstCookie = participantCookie(first)!;
      const secondCookie = participantCookie(second)!;

      const asked = await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .set('cookie', firstCookie)
        .send({ code: second.body.code, mode: 'pickup' })
        .expect(200);
      expect(asked.body).toMatchObject({
        code: first.body.code,
        me: { status: 'active' },
        outgoingRequest: { expiresAt: expect.any(String) },
      });

      const waiting = await request(server)
        .get(`${base}/current`)
        .set('cookie', secondCookie)
        .expect(200);
      await request(server)
        .post(`${base}/current/requests/${waiting.body.requests[0].id}/approve`)
        .set('cookie', secondCookie)
        .expect(200);

      const moved = await request(server)
        .get(`${base}/current`)
        .set('cookie', firstCookie)
        .expect(200);
      expect(moved.body).toMatchObject({
        code: second.body.code,
        outgoingRequest: null,
        participants: [{ isMe: false }, { isMe: true }],
      });
    });

    it('另一家門市的共享單不會蓋掉這家的參與者 cookie', async () => {
      const server = app.getHttpServer();
      const inA = await request(server)
        .post(base)
        .set('content-type', 'application/json')
        .send({ mode: 'pickup' })
        .expect(201);
      const cookieA = participantCookie(inA)!;

      const inB = await request(server)
        .post(baseB)
        .set('content-type', 'application/json')
        .set('cookie', cookieA)
        .send({ mode: 'pickup' })
        .expect(201);
      const cookieB = participantCookie(inB)!;
      expect(cookieB.split('=')[0]).not.toBe(cookieA.split('=')[0]);
      await request(server)
        .delete(`${baseB}/current/me`)
        .set('cookie', [cookieA, cookieB].join('; '))
        .expect(204)
        .expect((response) =>
          expect(
            setCookies(response).some((cookie) =>
              cookie.startsWith(`${cookieA.split('=')[0]}=`),
            ),
          ).toBe(false),
        );

      const current = await request(server)
        .get(`${base}/current`)
        .set('cookie', cookieA)
        .expect(200);
      expect(current.body.code).toBe(inA.body.code);
    });

    it('單已失效時清掉這家的 cookie，門市不存在時不清', async () => {
      const server = app.getHttpServer();
      const created = await request(server)
        .post(base)
        .set('content-type', 'application/json')
        .send({ mode: 'pickup' })
        .expect(201);
      const cookie = participantCookie(created)!;
      const name = cookie.split('=')[0];
      await request(server)
        .delete(`${base}/current/me`)
        .set('cookie', cookie)
        .expect(204);

      const stale = await request(server)
        .get(`${base}/current`)
        .set('cookie', cookie)
        .expect(404);
      expect(stale.body.code).toBe('sharedCartNotFound');
      expect(participantSetCookie(stale)).toMatch(
        new RegExp(`^${name}=;.*Expires=Thu, 01 Jan 1970`),
      );

      const unknownStore = await request(server)
        .get('/api/organizations/no-such-store/shared-carts/current')
        .set('cookie', cookie)
        .expect(404);
      expect(unknownStore.body.code).toBe('organizationNotFound');
      expect(participantSetCookie(unknownStore)).toBeUndefined();
    });

    it('用不同點餐模式加入時回和查無單號一樣的 404', async () => {
      const server = app.getHttpServer();
      const created = await request(server)
        .post(base)
        .set('content-type', 'application/json')
        .send({ mode: 'pickup' })
        .expect(201);

      const response = await request(server)
        .post(`${base}/join`)
        .set('content-type', 'application/json')
        .send({ code: created.body.code, mode: 'driveThru' })
        .expect(400);
      expect(response.body.code).toBe('inStoreQrCodeRequired');

      const counterSession = issueOrderQrSession(
        'shared-cart-org',
        'qr-secret',
        'counter',
        null,
      ).value;
      const joinAsCounter = (code: string) =>
        request(server)
          .post(`${base}/join`)
          .set('content-type', 'application/json')
          .set('x-lang', 'zh-TW')
          .set('cookie', `${ORDER_QR_SESSION_COOKIE}=${counterSession}`)
          .send({ code, mode: 'counter' })
          .expect(404);
      const mismatch = await joinAsCounter(created.body.code);
      const unknown = await joinAsCounter(
        ((Number(created.body.code) + 1) % 10_000).toString().padStart(4, '0'),
      );
      const { timestamp: _, ...body } = mismatch.body;
      const { timestamp: __, ...unknownBody } = unknown.body;
      expect(body).toEqual(unknownBody);
      expect(body).toMatchObject({
        code: 'sharedCartCodeNotFound',
        message: '找不到這張共享點餐單，請確認單號與點餐模式',
      });
      expect(participantSetCookie(mismatch)).toBeUndefined();
    });

    it('內用沒有桌位 QR session 時拒絕發起', () =>
      request(app.getHttpServer())
        .post(base)
        .set('content-type', 'application/json')
        .send({ mode: 'dineIn' })
        .expect(400));
  });

  describe('逾時未付款的訂單', () => {
    const credentials = {
      merchantId: 'e2e',
      hashIv: 'e2e-base-hash-iv',
      hashKey: 'e2e-base-hashkey',
    };
    const trades = new Map<
      string,
      { PaymentDate?: string; TradeStatus: string }
    >();

    const encrypted = (data: object) => ({
      Data: encryptData(
        encodeURIComponent(JSON.stringify(data)),
        credentials.hashKey,
        credentials.hashIv,
      ),
      TransCode: 1,
      TransMsg: '',
    });

    const queryResultOf = (merchantTradeNo: string) => {
      const trade = trades.get(merchantTradeNo);
      if (!trade) throw new Error(`unexpected trade ${merchantTradeNo}`);

      return { MerchantTradeNo: merchantTradeNo, PaymentDate: '', ...trade };
    };

    // 測試不連綠界，只有綠界的回覆是假的
    const answerAsEcpay = (url: string, body: unknown) => {
      if (url.endsWith('/QueryTradeInfo/V5')) {
        const fields = {
          MerchantID: credentials.merchantId,
          ...queryResultOf(
            new URLSearchParams(body as string).get('MerchantTradeNo')!,
          ),
        };

        return new URLSearchParams({
          ...fields,
          CheckMacValue: app
            .get(EcpayBaseService, { strict: false })
            .generateCheckMacValue(fields, credentials),
        }).toString();
      }

      if (url.endsWith('/GetTokenbyTrade'))
        return encrypted({
          RtnCode: 1,
          Token: 'token',
          TokenExpireDate: '2099/01/01 00:00:00',
        });

      if (url.endsWith('/CreatePayment'))
        return encrypted({
          RtnCode: 1,
          ThreeDInfo: { ThreeDURL: 'https://3d.e2e.invalid' },
        });

      if (url.endsWith('/QueryTrade')) {
        const { MerchantTradeNo } = JSON.parse(
          decodeUrlEncoded(
            decryptData(
              (body as { Data: string }).Data,
              credentials.hashKey,
              credentials.hashIv,
            ),
          ),
        ) as { MerchantTradeNo: string };
        const OrderInfo = queryResultOf(MerchantTradeNo);

        return encrypted(
          OrderInfo.TradeStatus === ECPAY_TRADE_STATUS.NotFound
            ? { RtnCode: 10000185, RtnMsg: 'Cant not find the trade data' }
            : { OrderInfo, RtnCode: 1 },
        );
      }

      throw new Error(`e2e must not call out: ${url}`);
    };

    const afterMinutes = async <T>(minutes: number, run: () => Promise<T>) => {
      vi.useFakeTimers({
        now: Date.now() + minutes * 60 * 1000,
        toFake: ['Date'],
      });
      try {
        return await run();
      } finally {
        vi.useRealTimers();
      }
    };

    const reconcileAfter = (minutes: number) =>
      afterMinutes(minutes, () =>
        app
          .get(EcpayUnpaidOrderReconcileService, { strict: false })
          .reconcileExpiredUnpaidOrders(),
      );

    const ordersUrl = '/api/organizations/unpaid-store/orders';
    const HOUR_MS = 60 * 60 * 1000;
    // 取餐時間只收整點到 15 分鐘的倍數；離取餐還早，付款期限就是下單後一小時
    const pickupTime = new Date(
      (Math.floor(Date.now() / HOUR_MS) + 6) * HOUR_MS,
    ).toISOString();

    const placeOrder = async (payment: 'ApplePay' | 'Credit' | 'Jkopay') => {
      const { body } = await request(app.getHttpServer())
        .post(ordersUrl)
        .send({
          customer: { email: 'guest@example.com', name: 'Guest' },
          invoice: { type: 'personal' },
          items: [
            { addOns: [], menuItemId: 'latte', modifiers: {}, quantity: 2 },
          ],
          mode: 'pickup',
          payment,
          pickupTime,
        })
        .expect(201);

      return body as { accessToken: string; id: string };
    };

    const startPayment = async (
      { accessToken, id: orderId }: { accessToken: string; id: string },
      integration: 'aio' | 'embedded',
    ): Promise<string> => {
      const { body } = await request(app.getHttpServer())
        .post(
          integration === 'aio' ? '/api/ecpay' : '/api/ecpay/embedded/token',
        )
        .send({
          TradeDesc: 'E2E',
          accessToken,
          orderId,
          ...(integration === 'aio' && { Language: 'ENG' }),
        })
        .expect(201);

      return integration === 'aio'
        ? body.fields.MerchantTradeNo
        : body.merchantTradeNo;
    };

    const payByCard = async (order: { accessToken: string; id: string }) => {
      const merchantTradeNo = await startPayment(order, 'embedded');
      await request(app.getHttpServer())
        .post('/api/ecpay/embedded/payment')
        .send({
          accessToken: order.accessToken,
          merchantTradeNo,
          payToken: 'pay-token',
        })
        .expect(201);

      return merchantTradeNo;
    };

    const statusOf = async ({
      accessToken,
      id,
    }: {
      accessToken: string;
      id: string;
    }) => {
      const { body } = await request(app.getHttpServer())
        .get(`${ordersUrl}/${id}`)
        .query({ accessToken })
        .expect(200);

      return body.orderStatus as string;
    };

    const beansLeft = async () =>
      Number(
        (
          await pglite.$client.query<{ inventory_level: string }>(
            `select inventory_level from ingredient where id = 'beans'`,
          )
        ).rows[0].inventory_level,
      );

    beforeAll(async () => {
      vi.spyOn(
        app.get(HttpService, { strict: false }),
        'post',
      ).mockImplementation(((url: string, body: unknown) =>
        of({ data: answerAsEcpay(url, body) })) as never);
      await pglite.$client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ('unpaid-org', 'Biru', 'unpaid-store', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
         insert into organization_operating_type (organization_id, operating_type) values ('unpaid-org', 'direct');
         insert into organization_qr_secret (organization_id, secret) values ('unpaid-org', 'qr-secret');
         insert into menu (id, organization_id, name) values ('menu', 'unpaid-org', '{"zh-TW":"菜單"}');
         insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
         insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
         insert into offer (id, menu_item_id, price, created_at) values ('latte-offer', 'latte', 100, now());
         insert into ingredient (id, organization_id, name, unit_code, inventory_level) values ('beans', 'unpaid-org', '{"zh-TW":"咖啡豆"}', 'GRM', 1000);
         insert into recipe (id, organization_id, menu_item_id, name) values ('latte-recipe', 'unpaid-org', 'latte', '{"zh-TW":"拿鐵"}');
         insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values ('latte-beans', 'latte-recipe', 'beans', 18);`,
      );
    });

    it('過了一小時的付款期限與 15 分鐘寬限仍未付款才取消，扣掉的庫存加回來', async () => {
      const order = await placeOrder('Jkopay');
      trades.set(await startPayment(order, 'aio'), {
        TradeStatus: ECPAY_TRADE_STATUS.Unpaid,
      });
      expect(await beansLeft()).toBe(964);

      for (const minutes of [59, 74]) {
        await reconcileAfter(minutes);
        expect(await statusOf(order)).toBe('OrderPaymentDue');
      }
      expect(await beansLeft()).toBe(964);

      await reconcileAfter(76);
      expect(await statusOf(order)).toBe('OrderCancelled');
      expect(await beansLeft()).toBe(1000);
    });

    it('刷卡失敗回文件沒列的代碼時逾時取消，查到付款時間的不取消', async () => {
      const failed = await placeOrder('Credit');
      const charged = await placeOrder('Credit');
      trades.set(await payByCard(failed), { TradeStatus: '10100058' });
      trades.set(await payByCard(charged), {
        PaymentDate: '2026/01/01 12:00:00',
        TradeStatus: '10100058',
      });

      await reconcileAfter(76);

      expect(await statusOf(failed)).toBe('OrderCancelled');
      expect(await statusOf(charged)).toBe('OrderPaymentDue');
    });

    it('綠界查無站內付的交易時視為沒付款，過了付款期限就取消', async () => {
      const order = await placeOrder('Credit');
      trades.set(await payByCard(order), {
        TradeStatus: ECPAY_TRADE_STATUS.NotFound,
      });

      await reconcileAfter(59);
      expect(await statusOf(order)).toBe('OrderPaymentDue');

      await reconcileAfter(61);
      expect(await statusOf(order)).toBe('OrderCancelled');
    });

    it('期限前才送出的站內付交易送出滿 40 分鐘才取消', async () => {
      const order = await placeOrder('Credit');
      trades.set(await afterMinutes(50, () => payByCard(order)), {
        TradeStatus: ECPAY_TRADE_STATUS.Unpaid,
      });

      await reconcileAfter(89);
      expect(await statusOf(order)).toBe('OrderPaymentDue');

      await reconcileAfter(91);
      expect(await statusOf(order)).toBe('OrderCancelled');
    });

    it('Apple Pay 改用站內付時，Token 有效的 30 分鐘內仍可能扣款，再多等 30 分鐘才取消', async () => {
      const route: { integration: string } = ECPAY_PAYMENT_ROUTES.ApplePay;
      const { integration } = route;
      route.integration = 'embedded';

      try {
        const order = await placeOrder('ApplePay');
        trades.set(
          await afterMinutes(50, () => startPayment(order, 'embedded')),
          { TradeStatus: ECPAY_TRADE_STATUS.Unpaid },
        );

        await reconcileAfter(119);
        expect(await statusOf(order)).toBe('OrderPaymentDue');

        await reconcileAfter(121);
        expect(await statusOf(order)).toBe('OrderCancelled');
      } finally {
        route.integration = integration;
      }
    });
  });

  describe('better-auth 的限流', () => {
    const signIn = (headers: Record<string, string>) =>
      request(app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .set(headers)
        .send({ email: 'nobody@example.com', password: 'wrong-password' });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('設定 CLIENT_IP_HEADER 後依該標頭的 IP 分桶，客戶端自帶的內部標頭無效', async () => {
      vi.stubEnv('CLIENT_IP_HEADER', 'CF-Connecting-IP');
      const visitor = { 'cf-connecting-ip': '203.0.113.21' };
      for (let i = 0; i < 3; i++)
        expect((await signIn(visitor)).status).not.toBe(429);
      expect((await signIn(visitor)).status).toBe(429);
      expect(
        (
          await signIn({
            ...visitor,
            'x-biru-client-ip': '203.0.113.99',
          })
        ).status,
      ).toBe(429);
      expect(
        (await signIn({ 'cf-connecting-ip': '203.0.113.22' })).status,
      ).not.toBe(429);
    });

    it('CLIENT_IP_HEADER 與 TRUSTED_PROXIES 都沒設時，只保留登入等敏感路徑的限制', async () => {
      vi.stubEnv('CLIENT_IP_HEADER', '');
      vi.stubEnv('TRUSTED_PROXIES', '');
      for (let i = 0; i < 110; i++)
        expect(
          (await request(app.getHttpServer()).get('/api/auth/get-session'))
            .status,
        ).not.toBe(429);
      for (let i = 0; i < 3; i++)
        expect((await signIn({})).status).not.toBe(429);
      expect((await signIn({})).status).toBe(429);
    });
  });
});
