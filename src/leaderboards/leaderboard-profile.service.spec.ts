import { PGlite } from '@electric-sql/pglite';
import { Logger, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { MailsService } from '../mails/mails.service.js';
import { NameModerationService } from '../users/name-moderation.service.js';

import { LeaderboardProfileService } from './leaderboard-profile.service.js';

const NOW = new Date('2026-12-15T04:00:00Z');

describe('LeaderboardProfileService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: LeaderboardProfileService;

  const serviceWith = (env: Record<string, string>) =>
    new LeaderboardProfileService(
      db,
      new ImageStorageService({
        get: (name: string) => env[name],
      } as unknown as ConfigService),
      new NameModerationService(
        db,
        {
          get: (name: string) => env[name],
        } as unknown as ConfigService,
        {} as MailsService,
      ),
    );

  const rejection = (code: string) => ({
    response: expect.objectContaining({ code }) as unknown,
  });

  const setColumns = (columns: string) =>
    client.query(`update "user" set ${columns} where id = 'amy'`);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = serviceWith({});
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await client.query(`delete from "user"`);
    await client.query(
      `insert into "user" (id, name, email, first_name, image) values ('amy', '許元碩', 'amy@example.com', '元碩', 'data:image/png;base64,AAAA')`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('自填的外部頭像網址不出現在預覽', async () => {
    await setColumns(
      `leaderboard_display = 'name', name_moderation_status = 'passed', image = 'https://tracker.example.com/a.png'`,
    );

    await expect(service.get('amy')).resolves.toMatchObject({
      shown: { display: 'name', imageUrl: null },
    });
  });

  it('預設匿名、兩個審核都待審，回傳遮罩名稱供同意前預覽', async () => {
    await expect(service.get('amy')).resolves.toEqual({
      display: 'anonymous',
      nickname: null,
      memberAvatar: false,
      consentAt: null,
      nameModerationStatus: 'pending',
      nicknameModerationStatus: 'pending',
      maskedName: '許*碩',
      shown: { display: 'anonymous', name: null, imageUrl: null },
    });
  });

  it('找不到會員回 404', async () => {
    await expect(service.get('missing')).rejects.toThrow(NotFoundException);
    await expect(
      service.update('missing', { display: 'anonymous' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('改成名稱或暱稱要同意，同意後記下時間', async () => {
    await expect(
      service.update('amy', { display: 'name' }),
    ).rejects.toMatchObject(rejection('leaderboardConsentRequired'));
    await expect(
      service.update('amy', { display: 'name', consent: false }),
    ).rejects.toMatchObject(rejection('leaderboardConsentRequired'));

    await expect(
      service.update('amy', { display: 'name', consent: true }),
    ).resolves.toMatchObject({ display: 'name', consentAt: NOW });
  });

  it('改回匿名不用同意，審核通過的名稱也立即不再公開', async () => {
    await setColumns(
      `leaderboard_display = 'name', name_moderation_status = 'passed', leaderboard_consent_at = now()`,
    );
    await expect(service.get('amy')).resolves.toMatchObject({
      shown: { display: 'name', name: '許*碩', imageUrl: null },
    });

    await expect(
      service.update('amy', { display: 'anonymous' }),
    ).resolves.toMatchObject({
      display: 'anonymous',
      shown: { display: 'anonymous', name: null, imageUrl: null },
    });
  });

  it('暱稱模式要有暱稱，擋保留字', async () => {
    await expect(
      service.update('amy', { display: 'nickname', consent: true }),
    ).rejects.toMatchObject(rejection('leaderboardNicknameRequired'));
    await expect(
      service.update('amy', {
        display: 'nickname',
        nickname: 'Biru 店長',
        consent: true,
      }),
    ).rejects.toMatchObject(rejection('leaderboardNicknameReserved'));
    await expect(service.get('amy')).resolves.toMatchObject({
      display: 'anonymous',
      nickname: null,
    });
  });

  it('暱稱改變才重設為待審，匿名時也能先設定暱稱', async () => {
    await expect(
      service.update('amy', { nickname: '咖啡貓' }),
    ).resolves.toMatchObject({ display: 'anonymous', consentAt: null });
    await setColumns(`leaderboard_nickname_moderation_status = 'passed'`);

    await expect(
      service.update('amy', {
        display: 'nickname',
        nickname: '咖啡貓',
        memberAvatar: true,
        consent: true,
      }),
    ).resolves.toMatchObject({
      nicknameModerationStatus: 'passed',
      memberAvatar: true,
      shown: { display: 'nickname', name: '咖啡貓', imageUrl: null },
    });

    await expect(
      service.update('amy', { nickname: '拿鐵貓', consent: true }),
    ).resolves.toMatchObject({
      nickname: '拿鐵貓',
      nicknameModerationStatus: 'pending',
      shown: { display: 'anonymous' },
    });
  });

  describe('暱稱審核', () => {
    const moderated = (insult: number) =>
      new Response(
        JSON.stringify({
          moderationCategories: [
            'Insult',
            'Profanity',
            'Derogatory',
            'Sexual',
          ].map((name) => ({
            name,
            confidence: name === 'Insult' ? insult : 0,
          })),
        }),
      );

    let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
    let moderatedService: LeaderboardProfileService;

    beforeEach(() => {
      fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      moderatedService = serviceWith({ GOOGLE_CLOUD_API_KEY: 'key' });
    });

    it('改暱稱時立即審核，通過即公開，被拒則不公開', async () => {
      fetchMock.mockResolvedValueOnce(moderated(0.1));
      await expect(
        moderatedService.update('amy', {
          display: 'nickname',
          nickname: '咖啡貓',
          consent: true,
        }),
      ).resolves.toMatchObject({
        nicknameModerationStatus: 'passed',
        shown: { display: 'nickname', name: '咖啡貓' },
      });

      fetchMock.mockResolvedValueOnce(moderated(0.9));
      await expect(
        moderatedService.update('amy', { nickname: '壞蛋', consent: true }),
      ).resolves.toMatchObject({
        nicknameModerationStatus: 'rejected',
        shown: { display: 'anonymous' },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('暱稱沒變不重新審核', async () => {
      await setColumns(
        `leaderboard_nickname = '咖啡貓', leaderboard_nickname_moderation_status = 'rejected'`,
      );

      await expect(
        moderatedService.update('amy', { nickname: '咖啡貓' }),
      ).resolves.toMatchObject({ nicknameModerationStatus: 'rejected' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('審核失敗維持待審', async () => {
      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));

      await expect(
        moderatedService.update('amy', { nickname: '咖啡貓' }),
      ).resolves.toMatchObject({ nicknameModerationStatus: 'pending' });
    });

    it('審核期間暱稱又被改掉時，不把結果寫到新的暱稱上', async () => {
      fetchMock.mockImplementationOnce(async () => {
        await setColumns(`leaderboard_nickname = '拿鐵貓'`);
        return moderated(0.1);
      });

      await expect(
        moderatedService.update('amy', { nickname: '咖啡貓' }),
      ).resolves.toMatchObject({
        nickname: '拿鐵貓',
        nicknameModerationStatus: 'pending',
      });
    });
  });
});
