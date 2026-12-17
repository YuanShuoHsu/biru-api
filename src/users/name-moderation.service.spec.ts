import { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import {
  NAME_MODERATION_BATCH_SIZE,
  NameModerationService,
} from './name-moderation.service.js';

const categories = (scores: Record<string, number> = {}) => ({
  moderationCategories: [
    'Toxic',
    'Insult',
    'Profanity',
    'Derogatory',
    'Sexual',
    'Violent',
  ].map((name) => ({ name, confidence: scores[name] ?? 0.01 })),
});

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('NameModerationService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  const sendNameRejected = vi.fn<MailsService['sendNameRejected']>();

  const serviceWith = (env: Record<string, string> = {}) =>
    new NameModerationService(
      db as unknown as DrizzleDB,
      {
        get: (name: string) => env[name],
      } as unknown as ConfigService,
      { sendNameRejected } as unknown as MailsService,
    );

  const withKey = () => serviceWith({ GOOGLE_CLOUD_API_KEY: 'key' });

  const statuses = async () =>
    (
      await client.query<{
        id: string;
        name_moderation_status: string;
        leaderboard_nickname_moderation_status: string;
      }>(
        `select id, name_moderation_status, leaderboard_nickname_moderation_status from "user" order by id`,
      )
    ).rows;

  const insertUser = (id: string, name: string, nickname: string | null) =>
    client.query(
      `insert into "user" (id, name, email, first_name, leaderboard_nickname) values ($1, $2, $3, '名', $4)`,
      [id, name, `${id}@example.com`, nickname],
    );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.query(`delete from "user"`);
    sendNameRejected.mockReset();
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('moderate', () => {
    it('沒有金鑰時不呼叫 API，維持待審', async () => {
      const service = serviceWith();

      expect(service.enabled).toBe(false);
      await expect(service.moderate('咖啡貓')).resolves.toBe('pending');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('以 header 帶金鑰送出純文字，四個類別都未超過門檻即通過', async () => {
      fetchMock.mockResolvedValue(respond(categories({ Toxic: 0.9 })));

      await expect(withKey().moderate('咖啡貓')).resolves.toBe('passed');
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'https://language.googleapis.com/v2/documents:moderateText',
      );
      expect(init).toMatchObject({
        method: 'POST',
        headers: { 'X-Goog-Api-Key': 'key' },
      });
      expect(JSON.parse(init!.body as string)).toEqual({
        document: { type: 'PLAIN_TEXT', content: '咖啡貓' },
      });
    });

    it.each(['Profanity', 'Insult', 'Sexual', 'Derogatory'])(
      '%s 超過門檻即拒絕',
      async (name) => {
        fetchMock.mockResolvedValue(respond(categories({ [name]: 0.8 })));

        await expect(withKey().moderate('x')).resolves.toBe('rejected');
      },
    );

    it('非 2xx、回應格式不符或缺少類別時維持待審', async () => {
      const service = withKey();
      fetchMock.mockResolvedValueOnce(respond({ error: {} }, 403));
      await expect(service.moderate('x')).resolves.toBe('pending');

      fetchMock.mockResolvedValueOnce(respond({}));
      await expect(service.moderate('x')).resolves.toBe('pending');

      fetchMock.mockResolvedValueOnce(
        respond({ moderationCategories: [{ name: 'Insult' }] }),
      );
      await expect(service.moderate('x')).resolves.toBe('pending');

      fetchMock.mockResolvedValueOnce(
        respond({
          moderationCategories: [{ name: 'Insult', confidence: 0.01 }],
        }),
      );
      await expect(service.moderate('x')).resolves.toBe('pending');
    });

    it('3 秒逾時，逾時或連線失敗時維持待審', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      fetchMock.mockRejectedValueOnce(
        new DOMException('timed out', 'TimeoutError'),
      );
      await expect(withKey().moderate('x')).resolves.toBe('pending');
      expect(timeout).toHaveBeenCalledWith(3000);
      expect(fetchMock.mock.calls[0][1]?.signal).toBe(
        timeout.mock.results[0].value,
      );

      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(withKey().moderate('x')).resolves.toBe('pending');
    });
  });

  describe('moderateField', () => {
    it('寫回結果，只在欄位仍是被審核的值時寫入', async () => {
      await insertUser('amy', '許元碩', '咖啡貓');
      fetchMock.mockImplementation(() =>
        Promise.resolve(respond(categories({ Insult: 0.9 }))),
      );

      await expect(
        withKey().moderateField('amy', 'nickname', '拿鐵貓'),
      ).resolves.toBe('rejected');
      await expect(
        withKey().moderateField('amy', 'name', '王小明'),
      ).resolves.toBe('rejected');
      expect(await statuses()).toEqual([
        {
          id: 'amy',
          name_moderation_status: 'pending',
          leaderboard_nickname_moderation_status: 'pending',
        },
      ]);

      await withKey().moderateField('amy', 'nickname', '咖啡貓');
      fetchMock.mockImplementation(() =>
        Promise.resolve(respond(categories())),
      );
      await withKey().moderateField('amy', 'name', '許元碩');
      expect(await statuses()).toEqual([
        {
          id: 'amy',
          name_moderation_status: 'passed',
          leaderboard_nickname_moderation_status: 'rejected',
        },
      ]);
    });

    it('審核失敗時不寫入', async () => {
      await insertUser('amy', '許元碩', '咖啡貓');
      await client.query(
        `update "user" set leaderboard_nickname_moderation_status = 'passed'`,
      );
      fetchMock.mockResolvedValue(respond({}, 500));

      await expect(
        withKey().moderateField('amy', 'nickname', '咖啡貓'),
      ).resolves.toBe('pending');
      expect(await statuses()).toMatchObject([
        { leaderboard_nickname_moderation_status: 'passed' },
      ]);
    });
  });

  describe('名稱被拒的通知信', () => {
    const rejectAll = () =>
      fetchMock.mockImplementation(() =>
        Promise.resolve(respond(categories({ Insult: 0.9 }))),
      );

    it('名稱從待審變成被拒時寄一次信，重審不再寄', async () => {
      await insertUser('amy', '壞蛋', null);
      rejectAll();

      await withKey().moderateField('amy', 'name', '壞蛋');
      await withKey().moderateField('amy', 'name', '壞蛋');

      expect(sendNameRejected).toHaveBeenCalledTimes(1);
      expect(sendNameRejected).toHaveBeenCalledWith('amy');
    });

    it('名稱通過時不寄', async () => {
      await insertUser('amy', '許元碩', null);
      fetchMock.mockResolvedValue(respond(categories()));

      await expect(
        withKey().moderateField('amy', 'name', '許元碩'),
      ).resolves.toBe('passed');
      expect(sendNameRejected).not.toHaveBeenCalled();
    });

    it('暱稱被拒時不寄', async () => {
      await insertUser('amy', '許元碩', '壞蛋');
      rejectAll();

      await expect(
        withKey().moderateField('amy', 'nickname', '壞蛋'),
      ).resolves.toBe('rejected');
      expect(sendNameRejected).not.toHaveBeenCalled();
    });

    it('名稱已改掉、沒有寫入時不寄', async () => {
      await insertUser('amy', '許元碩', null);
      rejectAll();

      await expect(
        withKey().moderateField('amy', 'name', '壞蛋'),
      ).resolves.toBe('rejected');
      expect(sendNameRejected).not.toHaveBeenCalled();
    });

    it('補審時被拒的名稱寄信', async () => {
      await insertUser('amy', '壞蛋', null);
      await insertUser('bob', '許元碩', null);
      await client.query(
        `update "user" set name_moderation_status = 'rejected' where id = 'bob'`,
      );
      rejectAll();

      await withKey().moderatePending();
      expect(sendNameRejected).toHaveBeenCalledTimes(1);
      expect(sendNameRejected).toHaveBeenCalledWith('amy');
    });
  });

  describe('moderatePending', () => {
    it('分批補審待審且非空的名稱與暱稱', async () => {
      const ids = Array.from(
        { length: NAME_MODERATION_BATCH_SIZE + 1 },
        (_, index) => `u${String(index).padStart(3, '0')}`,
      );
      for (const id of ids) await insertUser(id, id, null);
      await insertUser('blank', ' ', '');
      await insertUser('nick', '小明', '壞蛋');
      await client.query(
        `update "user" set name_moderation_status = 'rejected' where id = 'nick'`,
      );
      fetchMock.mockImplementation((_, init) =>
        Promise.resolve(
          respond(
            JSON.parse(init!.body as string).document.content === '壞蛋'
              ? categories({ Insult: 0.9 })
              : categories(),
          ),
        ),
      );

      await expect(withKey().moderatePending()).resolves.toBe(ids.length + 1);
      expect(fetchMock).toHaveBeenCalledTimes(ids.length + 1);
      const rows = await statuses();
      expect(rows.find(({ id }) => id === 'blank')).toEqual({
        id: 'blank',
        name_moderation_status: 'pending',
        leaderboard_nickname_moderation_status: 'pending',
      });
      expect(rows.find(({ id }) => id === 'nick')).toEqual({
        id: 'nick',
        name_moderation_status: 'rejected',
        leaderboard_nickname_moderation_status: 'rejected',
      });
      expect(
        rows.filter(
          ({ name_moderation_status }) => name_moderation_status === 'passed',
        ),
      ).toHaveLength(ids.length);
    });

    it('呼叫失敗就停止本次補審', async () => {
      await insertUser('amy', '許元碩', '咖啡貓');
      await insertUser('bob', '王小明', '拿鐵貓');
      fetchMock.mockResolvedValue(respond({}, 429));

      await expect(withKey().moderatePending()).resolves.toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
