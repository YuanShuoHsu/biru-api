import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SchedulerRegistry } from '@nestjs/schedule';

import type { PGlite } from '@electric-sql/pglite';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';

import { setupApp } from '../src/common/setup-app.js';
import { db } from '../src/db/index.js';
import { QuantAppModule } from '../src/quant/quant-app.module.js';

vi.hoisted(() => {
  Object.assign(process.env, {
    BETTER_AUTH_URL: 'http://localhost:3001',
    DATABASE_URL: 'postgres://e2e.invalid:5432/e2e',
    FALLBACK_LANGUAGE: 'zh-TW',
    FIELD_ENCRYPTION_KEYS: `v2:${Buffer.alloc(32, 2).toString('base64')}`,
    NEXT_ADMIN_URL: 'http://localhost:3002',
  });
});

vi.mock('../src/db/index.js', async () => {
  const { drizzle } = await import('drizzle-orm/pglite');
  const { createPGlite } = await import('./pglite.js');
  const schema = await import('../src/db/schema/index.js');

  return { db: drizzle(createPGlite(), { schema }) };
});

const session = (role: string, loginMethod = 'twoFactor') => ({
  session: { loginMethod },
  user: { id: 'alice', role, twoFactorEnabled: true },
});

describe('Quant app (e2e)', () => {
  const { $client } = db as unknown as PgliteDatabase & { $client: PGlite };
  const fetchMock = vi.fn<typeof fetch>();
  let app: NestExpressApplication;

  beforeAll(async () => {
    vi.stubGlobal('fetch', fetchMock);
    await $client.exec(
      `insert into "user" (id, name, email, first_name, last_name) values
         ('alice', 'Alice', 'alice@example.com', 'A', 'A');
       insert into quant_bot (id, user_id, environment, name, type, mode, symbol, status, config, investment) values
         ('bot', 'alice', 'http://localhost:3001', 'bot', 'webhook', 'paper', 'BTC_USDT', 'stopped', '{"orderAmount":100}', 1000);
       insert into quant_bot_event (id, bot_id, kind) values ('event', 'bot', 'started')`,
    );
    const moduleRef = await Test.createTestingModule({
      imports: [QuantAppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app, { origins: ['http://localhost:3002'], title: 'Quant' });
    await app.init();
  }, 60_000);

  beforeEach(() => {
    fetchMock.mockReset();
  });

  afterAll(async () => {
    await app.close();
    await $client.close();
    vi.unstubAllGlobals();
  });

  const getEvents = (cookie = 'better-auth.session_token=token') =>
    request(app.getHttpServer())
      .get('/api/quant/bots/bot/events')
      .set('cookie', cookie);

  it('向 biru-api 驗證 session，平台管理員讀得到自己的機器人紀錄', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json(session('admin'))),
    );

    const { body } = await getEvents().expect(200);

    expect(body).toMatchObject({ data: [{ id: 'event' }], total: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://localhost:3001/api/auth/get-session');
    expect(init?.headers).toEqual({
      cookie: 'better-auth.session_token=token',
    });
  });

  it.each([
    ['不是平台管理員', session('user'), 403],
    ['沒通過兩步驟驗證', session('admin', 'password'), 403],
    ['沒有 session', null, 401],
  ])('%s時拒絕', async (_, body, status) => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(body)));

    await getEvents().expect(status);
  });

  it('biru-api 連不上時回 503，不放行', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const { body } = await getEvents().expect(503);

    expect(body).toMatchObject({ code: 'apiUnavailable' });
  });

  it('執行機器人的定時工作', () => {
    expect(app.get(SchedulerRegistry).getIntervals()).toHaveLength(4);
  });

  it('webhook 不用登入，解析 body 後以 token 拒絕', async () => {
    await request(app.getHttpServer())
      .post('/api/quant/webhooks/bot')
      .send({ action: 'buy', token: 'wrong' })
      .expect(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['/api/auth/get-session', '/api/organizations', '/api/health'])(
    '不提供點餐 API 的 %s',
    async (path) => {
      await request(app.getHttpServer()).get(path).expect(404);
    },
  );
});
