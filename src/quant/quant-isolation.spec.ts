import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createHash } from 'node:crypto';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { QuantBotsService } from './bots/quant-bots.service.js';
import type { CreateQuantBotDto } from './dto/quant-bot.dto.js';
import { QuantEngineService } from './engine/quant-engine.service.js';

const API_URL = 'http://localhost:3001';
const NOW = new Date('2026-06-01T00:00:00Z');

describe('量化機器人（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  const engine = {
    signal: vi.fn(),
    stopRunner: vi.fn().mockResolvedValue(true),
    tick: vi.fn(),
  };
  const account = { resolveCredentials: vi.fn() };
  const aiKeys = { find: vi.fn().mockResolvedValue({ configured: false }) };
  const symbols = {
    get: () =>
      Promise.resolve({
        amountPrecision: 2,
        baseCurrency: 'BTC',
        basePrecision: 4,
        maxTradeSize: '100',
        minAmount: '5',
        minTradeSize: '0.0001',
        quoteCurrency: 'USDT',
        quotePrecision: 2,
        symbol: 'BTC_USDT',
      }),
    marketTypeOf: () => Promise.resolve('SPOT'),
  };
  let bots: QuantBotsService;

  const createEngine = () =>
    new (
      QuantEngineService as unknown as new (
        ...args: unknown[]
      ) => QuantEngineService
    )(db, {}, {}, new EventEmitter2());

  const insertBot = (
    id: string,
    { environment = API_URL, status = 'running', userId = 'alice' } = {},
  ) =>
    client.query(
      `insert into quant_bot (id, user_id, environment, name, type, mode, symbol, status, config, investment, webhook_token_hash)
       values ($1, $2, $3, $1, 'webhook', 'paper', 'BTC_USDT', $4, '{"orderAmount":100}', 1000, $5)`,
      [
        id,
        userId,
        environment,
        status,
        createHash('sha256').update('token').digest('hex'),
      ],
    );

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    bots = new (
      QuantBotsService as unknown as new (
        ...args: unknown[]
      ) => QuantBotsService
    )(
      db,
      account,
      {},
      aiKeys,
      engine,
      {},
      {},
      { lastPrice: () => 100 },
      {},
      {},
      {},
      symbols,
    );
    await client.exec(
      `insert into "user" (id, name, email, first_name, last_name) values
         ('alice', 'Alice', 'alice@example.com', 'A', 'A'),
         ('bob', 'Bob', 'bob@example.com', 'B', 'B')`,
    );
  }, 60_000);

  beforeEach(async () => {
    vi.stubEnv('BETTER_AUTH_URL', API_URL);
    vi.clearAllMocks();
    await client.exec('delete from quant_bot; delete from quant_engine_lease');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await client.close();
  });

  describe('引擎租約', () => {
    it('同一環境只有一台伺服器執行；放手後另一台才接手', async () => {
      const first = createEngine();
      const second = createEngine();

      await first.tick();
      await second.tick();
      expect([first.hasLease, second.hasLease]).toEqual([true, false]);

      await first.onModuleDestroy();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await second.tick();
      expect(second.hasLease).toBe(true);
    });

    it('不同環境各自執行', async () => {
      const local = createEngine();
      const stage = createEngine();

      await local.tick();
      vi.stubEnv('BETTER_AUTH_URL', 'https://stage.example.com');
      await stage.tick();

      expect([local.hasLease, stage.hasLease]).toEqual([true, true]);
    });

    it('續約中斷時，在租約過期前 10 秒就停止下單', async () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
      const service = createEngine();
      await service.tick();

      vi.setSystemTime(NOW.getTime() + 19_999);
      expect(service.hasLease).toBe(true);
      vi.setSystemTime(NOW.getTime() + 20_000);
      expect(service.hasLease).toBe(false);
    });
  });

  describe('機器人的擁有者', () => {
    it('別人或其他環境的機器人一律當作不存在', async () => {
      await insertBot('bot');
      await insertBot('stage-bot', {
        environment: 'https://stage.example.com',
      });

      const denied = [
        () => bots.findOne('bob', 'bot'),
        () => bots.start('bob', 'bot'),
        () => bots.stop('bob', 'bot', {}),
        () => bots.listEvents('bob', 'bot'),
        () => bots.listFillMarkers('bob', 'bot', NOW.toISOString()),
        () => bots.findOne('alice', 'stage-bot'),
      ];
      for (const call of denied)
        await expect(call()).rejects.toMatchObject({ status: 404 });
      expect(engine.stopRunner).not.toHaveBeenCalled();

      await expect(bots.list('bob')).resolves.toEqual({ data: [], total: 0 });
      await expect(bots.list('alice')).resolves.toMatchObject({
        data: [{ id: 'bot' }],
        total: 1,
      });
    });
  });

  describe('Webhook 訊號', () => {
    const signal = { action: 'buy', token: 'token' } as const;

    it('權杖錯誤或機器人不存在時回 401，不轉交引擎', async () => {
      await insertBot('bot');

      for (const [id, token] of [
        ['bot', 'wrong'],
        ['missing', 'token'],
      ])
        await expect(
          bots.receiveWebhook(id, { ...signal, token }),
        ).rejects.toMatchObject({ status: 401 });
      expect(engine.signal).not.toHaveBeenCalled();
    });

    it('機器人沒在執行時回 409', async () => {
      await insertBot('bot', { status: 'stopped' });

      await expect(bots.receiveWebhook('bot', signal)).rejects.toMatchObject({
        status: 409,
      });
      expect(engine.signal).not.toHaveBeenCalled();
    });

    it('同一個訊號編號只執行一次，沒帶編號的每次都執行', async () => {
      await insertBot('bot');

      await bots.receiveWebhook('bot', { ...signal, id: 'a' });
      await bots.receiveWebhook('bot', { ...signal, id: 'a' });
      expect(engine.signal).toHaveBeenCalledTimes(1);

      await bots.receiveWebhook('bot', signal);
      await bots.receiveWebhook('bot', signal);
      expect(engine.signal).toHaveBeenCalledTimes(3);
    });
  });

  describe('建立機器人', () => {
    const dto = {
      config: { orderAmount: 100 },
      investment: 1000,
      mode: 'paper',
      name: '測試',
      symbol: 'BTC_USDT',
    } as unknown as CreateQuantBotDto;

    it('權杖只在建立時回傳一次，資料庫只存雜湊', async () => {
      const { id, webhookToken } = await bots.create('alice', 'webhook', dto);

      expect(webhookToken).toEqual(expect.any(String));
      const { rows } = await client.query(
        'select webhook_token_hash as hash, status, user_id as "userId" from quant_bot',
      );
      expect(rows).toEqual([
        {
          hash: createHash('sha256').update(webhookToken!).digest('hex'),
          status: 'stopped',
          userId: 'alice',
        },
      ]);
      expect(await bots.findOne('alice', id)).not.toHaveProperty(
        'webhookToken',
      );
    });

    it('實盤沒選 API 金鑰，或沒設 AI 金鑰時不建立', async () => {
      const invalid = [
        ['webhook', { mode: 'live' }],
        [
          'ai',
          {
            config: {
              interval: '60M',
              maxOrderAmount: 100,
              source: 'claude_api',
            },
          },
        ],
      ] as const;
      for (const [type, overrides] of invalid)
        await expect(
          bots.create('alice', type, {
            ...dto,
            ...overrides,
          } as unknown as CreateQuantBotDto),
        ).rejects.toMatchObject({ status: 400 });

      await expect(bots.list('alice')).resolves.toMatchObject({ total: 0 });
    });
  });
});
