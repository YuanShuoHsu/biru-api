import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { PGlite } from '@electric-sql/pglite';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types.js';

import { AppModule } from '../src/app.module.js';
import { db } from '../src/db/index.js';

const SECRET = 'uber-secret';

await vi.hoisted(async () => {
  const { E2E_ENV } = await import('./e2e-env.js');
  Object.assign(process.env, E2E_ENV, {
    UBER_EATS_CLIENT_ID: 'client',
    UBER_EATS_CLIENT_SECRET: 'uber-secret',
    UBER_EATS_OPERATION_MODE: 'Test',
  });
});

vi.mock('../src/db/index.js', async () => {
  const { drizzle } = await import('drizzle-orm/pglite');
  const { createPGlite } = await import('./pglite.js');
  const schema = await import('../src/db/schema/index.js');

  return { db: drizzle(createPGlite(), { schema }) };
});

describe('設定 Uber Eats 金鑰後的 webhook (e2e)', () => {
  const pglite = db as unknown as PgliteDatabase & { $client: PGlite };
  let app: INestApplication<App>;

  const send = (body: string, signed = body) =>
    request(app.getHttpServer())
      .post('/api/delivery-platforms/uber-eats/webhooks')
      .set('Content-Type', 'application/json')
      .set(
        'X-Uber-Signature',
        createHmac('sha256', SECRET).update(signed).digest('hex'),
      )
      .send(body);

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('e2e must not call out')),
    );
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix('api');
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pglite.$client.close();
    vi.unstubAllGlobals();
  });

  it('以收到的原始內容驗簽，空白不同也算得對', () =>
    send(
      '{ "event_type": "orders.notification",  "meta": { "resource_id": "order", "user_id": "unknown" } }',
    ).expect(200));

  it('內容被改過就拒絕', () =>
    send('{"event_type":"orders.cancel"}', '{}').expect(401));

  it('沒設定的 foodpanda 仍回 404', () =>
    request(app.getHttpServer())
      .post('/api/delivery-platforms/foodpanda/order/store')
      .send({})
      .expect(404));
});
