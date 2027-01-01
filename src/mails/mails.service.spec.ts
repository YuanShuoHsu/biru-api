import {
  MAILER_OPTIONS,
  MailerService,
  type ISendMailOptions,
  type MailerOptions,
} from '@nestjs-modules/mailer';
import { BadGatewayException, Global, Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { PGlite } from '@electric-sql/pglite';
import { createEmailVerificationToken } from 'better-auth/api';
import type { OTPOptions } from 'better-auth/plugins';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule } from 'nestjs-i18n';
import { join } from 'node:path';

import { createPGlite } from '../../test/pglite.js';
import { PRODUCT_NAME } from '../common/constants/product.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { type Language, languagesEnum } from '../db/schema/enums.js';
import * as schema from '../db/schema/index.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { MailsModule } from './mails.module.js';
import { MailsService } from './mails.service.js';

describe('MailsService 語系', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: MailsService;
  let options: MailerOptions;
  let sent: { subject: string; html: string }[];
  let sendMail: MailerService['sendMail'];

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });

    @Global()
    @Module({
      providers: [{ provide: DRIZZLE, useValue: db }],
      exports: [DRIZZLE],
    })
    class TestDrizzleModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          isGlobal: true,
          load: [
            () => ({
              BETTER_AUTH_URL: 'http://localhost:3001',
              FALLBACK_LANGUAGE: 'zh-TW',
              MAIL_PREVIEW: 'true',
              MAIL_USER: 'smtp-user',
              MAIL_FROM: 'support@example.com',
              NEXT_URL: 'http://localhost:3000',
            }),
          ],
        }),
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
        MailsModule,
        TestDrizzleModule,
      ],
    })
      .overrideGuard(AdminGuard)
      .useValue({})
      .compile();

    options = moduleRef.get<MailerOptions>(MAILER_OPTIONS);
    sendMail = vi
      .spyOn(moduleRef.get(MailerService), 'sendMail')
      .mockImplementation(
        (data: ISendMailOptions) =>
          new Promise((resolve, reject) => {
            const mail = { data: { ...data } as { html?: string } };
            const done = (error?: unknown) => {
              if (error) return reject(error);
              sent.push({ subject: data.subject!, html: mail.data.html! });
              resolve({} as Awaited<ReturnType<MailerService['sendMail']>>);
            };
            if (mail.data.html) return done();
            options.template!.adapter!.compile(mail, done, options);
          }),
      );
    service = moduleRef.get(MailsService);

    await db.insert(schema.user).values([
      {
        id: 'invitee',
        email: 'invitee@example.com',
        emailVerified: true,
        firstName: 'Ann',
        lang: 'ja',
        name: 'Ann',
      },
      {
        id: 'unverified',
        email: 'unverified@example.com',
        firstName: 'Eve',
        lang: 'ko',
        name: 'Eve',
      },
    ]);
    await db.insert(schema.organization).values({
      id: 'store',
      name: 'Biru',
      slug: 'biru',
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '中正區',
      addressRegion: '臺北市',
      postalCode: '100',
      streetAddress: '忠孝西路一段 1 號',
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(() => {
    sent = [];
  });

  const request = (acceptLanguage?: string) =>
    new Request('http://localhost:3001/api/auth', {
      headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
    });

  const sendVerificationEmail = (
    lang: Language | undefined,
    acceptLanguage?: string,
  ) =>
    service.sendVerificationEmail(
      {
        user: { email: 'ann@example.com', name: 'Ann', lang },
        url: 'http://localhost:3001/api/auth/verify-email?token=t',
        token: 't',
      },
      request(acceptLanguage),
    );

  it('收件人的 lang 優先於請求的 Accept-Language', async () => {
    await sendVerificationEmail('ja', 'en-US,en;q=0.9');

    expect(sent[0].subject).toBe(
      'Biru Coffeeへようこそ！メールアドレスをご確認ください',
    );
    expect(sent[0].html).toContain('ようこそ、Annさん！');
    expect(sent[0].html).toContain(
      'http://localhost:3000/ja/auth/verify-email',
    );
  });

  it('收件人沒有有效 lang 時解析 Accept-Language', async () => {
    await sendVerificationEmail(undefined, 'en-US,en;q=0.9');

    expect(sent[0].subject).toBe('Welcome to Biru Coffee! Confirm your Email');
    expect(sent[0].html).toContain('Welcome, Ann!');

    await sendVerificationEmail('fr' as Language, 'zh-Hant-HK');

    expect(sent[1].subject).toBe('歡迎來到 Biru Coffee！請確認您的電子郵件');
  });

  it('更換 email 時，新信箱收到的是確認更換的信，完成後不寄歡迎信', async () => {
    const user = { email: 'new@example.com', name: 'Ann', lang: 'en' as const };
    const tokenOf = (requestType?: string) =>
      createEmailVerificationToken(
        'secret',
        'old@example.com',
        'new@example.com',
        3600,
        { requestType, userId: 'ann' },
      );
    const verified = (token: string) =>
      service.afterEmailVerification(
        { user },
        new Request(
          `http://localhost:3001/api/auth/verify-email?token=${token}`,
        ),
      );
    const token = await tokenOf('change-email-verification');

    await service.sendVerificationEmail(
      {
        user,
        url: `http://localhost:3001/api/auth/verify-email?token=${token}`,
        token,
      },
      request(),
    );
    await verified(token);

    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe(
      'Confirm your Biru Coffee email address change',
    );
    expect(sent[0].html).toContain('<strong>new@example.com</strong>');

    await verified(await tokenOf());

    expect(sent[1].subject).toContain('Welcome');
  });

  it('都沒有時用 FALLBACK_LANGUAGE', async () => {
    await sendVerificationEmail(undefined, 'fr-FR');

    expect(sent[0].subject).toBe('歡迎來到 Biru Coffee！請確認您的電子郵件');
    expect(sent[0].html).toContain('歡迎您，Ann！');
  });

  const sendInvitationEmail = (email: string, acceptLanguage: string) =>
    service.sendInvitationEmail(
      {
        id: 'invitation',
        email,
        role: 'member',
        organization: { id: 'store', name: 'Biru' },
        inviter: { user: { name: 'Owner', email: 'owner@example.com' } },
      },
      request(acceptLanguage),
    );

  it('邀請已註冊的使用者時用受邀者的 lang', async () => {
    await sendInvitationEmail('Invitee@Example.com', 'en-US,en;q=0.9');

    expect(sent[0].subject).toBe('Biru Coffee の Biru に招待されました');
    expect(sent[0].html).toContain('招待が届いています！');
    expect(sent[0].html).toContain(
      'http://localhost:3000/ja/auth/accept-invitation',
    );
  });

  it('受邀者尚未註冊時用邀請人請求的語系', async () => {
    await sendInvitationEmail('new@example.com', 'en-US,en;q=0.9');

    expect(sent[0].subject).toBe("You're invited to join Biru on Biru Coffee");
    expect(sent[0].html).toContain('invited');
  });

  it('受邀 email 對應的帳號沒驗證時用邀請人請求的語系', async () => {
    await sendInvitationEmail('unverified@example.com', 'en-US,en;q=0.9');

    expect(sent[0].subject).toBe("You're invited to join Biru on Biru Coffee");
  });

  it('邀請信頁尾顯示邀請門市的地址，不再是範本假地址', async () => {
    await sendInvitationEmail('Invitee@Example.com', 'en-US,en;q=0.9');
    await sendInvitationEmail('new@example.com', 'en-US,en;q=0.9');

    expect(sent[0].html).toContain(
      'Biru<br>台湾, 100, 臺北市, 中正區, 忠孝西路一段 1 號',
    );
    expect(sent[1].html).toContain(
      'Biru<br>忠孝西路一段 1 號, 中正區, 臺北市, 100, Taiwan',
    );
    expect(sent.map(({ html }) => html).join()).not.toContain('Street Rd.');
  });

  it('名稱裡的 $t(...) 照字面寄出，不會被展開成其他翻譯', async () => {
    await db
      .update(schema.organization)
      .set({ name: '$t(mail.organization_invitation.action_button)' })
      .where(eq(schema.organization.id, 'store'));
    onTestFinished(async () => {
      await db
        .update(schema.organization)
        .set({ name: 'Biru' })
        .where(eq(schema.organization.id, 'store'));
    });

    await service.sendInvitationEmail(
      {
        id: 'invitation',
        email: 'new@example.com',
        role: 'member',
        organization: {
          id: 'store',
          name: '$t(mail.organization_invitation.action_button)',
        },
        inviter: {
          user: {
            name: '$t(mail.organization_invitation.roles.admin)',
            email: 'owner@example.com',
          },
        },
      },
      request('zh-TW'),
    );

    expect(sent[0].subject).toContain(
      '$t(mail.organization_invitation.action_button)',
    );
    expect(sent[0].html).toContain(
      '$t(mail.organization_invitation.roles.admin) 邀請您',
    );
    expect(sent[0].html).toContain(
      '上的 $t(mail.organization_invitation.action_button)。',
    );
    expect(sent[0].html).toContain(
      '$t(mail.organization_invitation.action_button)<br>',
    );
  });

  it('門市地址的 HTML 會被跳脫，國家代碼不合法時照原樣顯示', async () => {
    await db
      .update(schema.organization)
      .set({ addressCountry: 'Taiwan', streetAddress: '<b>1 號</b>' })
      .where(eq(schema.organization.id, 'store'));
    onTestFinished(async () => {
      await db
        .update(schema.organization)
        .set({ addressCountry: 'TW', streetAddress: '忠孝西路一段 1 號' })
        .where(eq(schema.organization.id, 'store'));
    });

    await sendInvitationEmail('new@example.com', 'en-US,en;q=0.9');

    expect(sent[0].html).toContain('&lt;b&gt;1 號&lt;/b&gt;');
    expect(sent[0].html).toContain(', Taiwan');
  });

  it('安全提示寫出請求的作業系統與瀏覽器，沒有 user-agent 時寫 Unknown', async () => {
    await service.sendVerificationEmail(
      {
        user: { email: 'ann@example.com', name: 'Ann', lang: 'en' },
        url: 'http://localhost:3001/api/auth/verify-email?token=t',
        token: 't',
      },
      new Request('http://localhost:3001/api/auth', {
        headers: {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      }),
    );
    await sendVerificationEmail('en');

    expect(sent[0].html).toContain('from a Windows device using Chrome');
    expect(sent[1].html).toContain('from a Unknown device using Unknown');
  });

  it('沒有 user-agent 時，安全提示的未知裝置用收件人語系', async () => {
    await sendVerificationEmail('zh-TW');

    expect(sent[0].html).toContain('使用 未知 的 未知 裝置');
  });

  it('其他驗證信頁尾只留產品名稱', async () => {
    await sendVerificationEmail('en');

    expect(sent[0].html).not.toContain('Street Rd.');
  });

  it('寄件人用 MAIL_FROM，不用 SMTP 帳號', () => {
    expect(options.defaults).toEqual({
      from: `"${PRODUCT_NAME}" <support@example.com>`,
    });
  });

  it('聯絡客服的連結寄到寄件信箱，不指向前台不存在的頁面', async () => {
    await sendVerificationEmail('en');

    expect(sent[0].html).toContain('href="mailto:support@example.com"');
    expect(sent[0].html).not.toContain('/company/contact');
  });

  it('邀請信以受邀者的語系顯示角色', async () => {
    await sendInvitationEmail('Invitee@Example.com', 'en-US,en;q=0.9');
    await sendInvitationEmail('new@example.com', 'en-US,en;q=0.9');

    expect(sent[0].html).toContain('メンバー');
    expect(sent[0].html).not.toMatch(/\bmember\b/);
    expect(sent[1].html).toContain('as a member.');
  });

  const spyLoggerError = () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    return error;
  };

  const smtpError = () =>
    Object.assign(
      new Error(
        "Can't send mail - all recipients were rejected: 550 <ann@example.com>",
      ),
      {
        code: 'EENVELOPE',
        response: '550 5.1.1 <ann@example.com> unknown user, auth smtp-user',
        responseCode: 550,
      },
    );

  it('寄信失敗時記錄種類與遮罩後的收件人，不往外丟', async () => {
    const error = spyLoggerError();
    vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

    await expect(sendVerificationEmail('ja')).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledOnce();
    const [message] = error.mock.calls[0] as [string];
    expect(message).toContain('send-verification-email');
    expect(message).toContain('a***@example.com');
    expect(message).toContain('all recipients were rejected');
    expect(message).not.toContain('ann@example.com');
  });

  it('寄信失敗的 log 遮掉 SMTP 回應帶出的網址', async () => {
    const error = spyLoggerError();
    vi.mocked(sendMail).mockRejectedValueOnce(
      new Error(
        '554 5.7.1 Message rejected: http://localhost:3000/ja/auth/reset-password?token=secret blocked',
      ),
    );

    await sendVerificationEmail('ja');

    const [message] = error.mock.calls[0] as [string];
    expect(message).toContain('554 5.7.1 Message rejected: [url] blocked');
    expect(message).not.toMatch(/localhost|secret/);
  });

  it('非 Error 的寄信失敗也記 log 且不往外丟', async () => {
    const error = spyLoggerError();
    vi.mocked(sendMail).mockRejectedValueOnce('socket closed');

    await expect(sendVerificationEmail('ja')).resolves.toBeUndefined();

    expect(error.mock.calls[0][0]).toContain('socket closed');
  });

  it('測試信寄送失敗時回 502，只附 SMTP 錯誤碼', async () => {
    vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

    const error = await service
      .sendTestEmail({ email: 'ann@example.com' }, 'en')
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).getStatus()).toBe(502);
    const response = (error as BadGatewayException).getResponse();
    expect(response).toMatchObject({
      error: 'Bad Gateway',
      smtp: { code: 'EENVELOPE', responseCode: 550 },
    });
    expect(JSON.stringify(response)).not.toMatch(/ann@example\.com|smtp-user/);
  });

  it('測試信寄送因非 Error 失敗時仍回 502', async () => {
    vi.mocked(sendMail).mockRejectedValueOnce('socket closed');

    const error = await service
      .sendTestEmail({ email: 'ann@example.com' }, 'en')
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).getStatus()).toBe(502);
  });

  describe('sendPointsExpiryReminder', () => {
    const expiresAt = new Date('2026-12-03T15:59:00Z');

    beforeAll(async () => {
      await db.insert(schema.user).values([
        {
          id: 'unsubscribed',
          email: 'unsubscribed@example.com',
          emailSubscribed: false,
          firstName: 'Bob',
          name: 'Bob',
        },
        {
          id: 'banned',
          email: 'banned@example.com',
          banned: true,
          firstName: 'Cid',
          name: 'Cid',
        },
        {
          id: 'unbanned',
          email: 'unbanned@example.com',
          banned: true,
          banExpires: new Date(Date.now() - 60_000),
          firstName: 'Dee',
          name: 'Dee',
        },
      ]);
    });

    it('用會員的 lang，附我的點數連結，不附取消訂閱', async () => {
      await expect(
        service.sendPointsExpiryReminder({
          userId: 'invitee',
          points: 1200,
          expiresAt,
        }),
      ).resolves.toBe(true);

      expect(sendMail).toHaveBeenLastCalledWith(
        expect.objectContaining({ to: 'invitee@example.com' }),
      );
      expect(sent[0].subject).toBe('ねこ缶 1,200 個が 2026/12/03 に失効します');
      expect(sent[0].html).toContain(
        'href="http://localhost:3000/ja/auth/points/transactions"',
      );
      expect(sent[0].html).not.toContain('auth/settings');
    });

    it('停權中的會員不寄；停權到期或 emailSubscribed 為 false 的照寄', async () => {
      const remind = (userId: string) =>
        service.sendPointsExpiryReminder({ userId, points: 10, expiresAt });

      await expect(remind('banned')).resolves.toBe(false);
      expect(sent).toEqual([]);

      await expect(remind('unbanned')).resolves.toBe(true);
      await expect(remind('unsubscribed')).resolves.toBe(true);
      expect(sent).toHaveLength(2);
    });

    it('寄送失敗時往外丟，讓呼叫端不標記已提醒', async () => {
      vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

      await expect(
        service.sendPointsExpiryReminder({
          userId: 'invitee',
          points: 10,
          expiresAt,
        }),
      ).rejects.toThrow(
        "Failed to send points-expiry-reminder email to i***@example.com: Can't send mail - all recipients were rejected: 550 <a***@example.com>",
      );
    });
  });

  describe('sendMemberTierChanged', () => {
    const member = {
      email: 'invitee@example.com',
      id: 'tier-invitee',
      lang: 'en',
    } as const;
    const expiresAt = new Date('2027-12-22T15:59:59.999Z');

    it('用會員的 lang 寫等級名稱與新的有效期限，不附取消訂閱', async () => {
      await service.sendMemberTierChanged(member, {
        expiresAt,
        fromTier: 'starter',
        gifts: {
          discount: 1,
          expiresAt: new Date('2027-03-22T16:00:00Z'),
          freeDrink: 2,
        },
        kind: 'upgraded',
        returnOffer: null,
        toTier: 'gold',
      });

      expect(sent[0].subject).toBe("You've been upgraded to Cat Alien");
      expect(sent[0].html).toContain('from Kitten to Cat Alien');
      expect(sent[0].html).toContain('valid until Dec 22, 2027');
      expect(sent[0].html).toContain('× 2, valid until Mar 22, 2027');
      expect(sent[0].html).toContain('NT$50 off, valid until Mar 22, 2027');
      expect(sent[0].html).toContain(
        'href="http://localhost:3000/en/auth/points/tier"',
      );
      expect(sent[0].html).not.toContain('auth/settings');
    });

    it('降回 starter 時不寫有效期限，並說明是退款造成', async () => {
      await service.sendMemberTierChanged(member, {
        expiresAt,
        fromTier: 'bronze',
        gifts: null,
        kind: 'refund',
        returnOffer: null,
        toTier: 'starter',
      });

      expect(sent[0].html).toContain('refunded or canceled');
      expect(sent[0].html).toContain('taken back as well');
      expect(sent[0].html).not.toContain('valid until');
    });

    it('寄送失敗時往外丟，讓呼叫端重試', async () => {
      vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

      await expect(
        service.sendMemberTierChanged(member, {
          expiresAt,
          fromTier: 'gold',
          gifts: null,
          kind: 'expired',
          returnOffer: null,
          toTier: 'silver',
        }),
      ).rejects.toThrow('Failed to send member-tier-changed email');
    });

    it('到期降級時，只對訂閱的會員寫升回還差幾個與會送的禮，並附取消訂閱', async () => {
      const ids = ['tier-return', 'tier-return-unsubscribed'];
      await db.insert(schema.user).values(
        ids.map((id, index) => ({
          email: `${id}@example.com`,
          emailSubscribed: !index,
          emailVerified: true,
          firstName: 'Ann',
          id,
          name: 'Ann',
        })),
      );

      for (const id of ids)
        await service.sendMemberTierChanged(
          { email: `${id}@example.com`, id, lang: 'zh-TW' },
          {
            expiresAt,
            fromTier: 'silver',
            gifts: null,
            kind: 'expired',
            returnOffer: { gift: 'discount', points: 1 },
            toTier: 'bronze',
          },
        );

      expect(sent).toHaveLength(2);
      expect(sent[0].html).toContain(
        '再獲得 1 個貓罐頭（約消費 $50），就能升回成貓，並送您一張 $50 優惠券',
      );
      expect(sent[0].html).toContain('取消訂閱');
      expect(sent[1].html).toContain('您現有的貓罐頭不會因此減少');
      expect(sent[1].html).not.toContain('升回成貓');
      expect(sent[1].html).not.toContain('取消訂閱');
    });
  });

  describe('sendCustomerReward', () => {
    const prize = { couponCode: null, organizationName: null, points: 1200 };

    it('每份獎勵一行，用會員的 lang 寫範圍、名次與獎勵', async () => {
      await service.sendCustomerReward(
        { email: 'invitee@example.com', lang: 'zh-TW' },
        'issued',
        [
          { ...prize, board: 'visits', period: '2026-12', rank: 2 },
          {
            couponCode: 'THANKS',
            organizationName: 'A 店',
            points: null,
            serial: 1000,
          },
        ],
      );

      expect(sent[0].subject).toBe('恭喜，您獲得獎勵！');
      expect(sent[0].html).toContain(
        '全品牌 2026年12月 來店天數排行榜第 2 名：1,200 個貓罐頭',
      );
      expect(sent[0].html).toContain('A 店第 1,000 位顧客：優惠券 THANKS');
      expect(sent[0].html).toContain(
        'href="http://localhost:3000/zh-TW/vouchers"',
      );
    });

    it('收回時說明是全額退款造成', async () => {
      await service.sendCustomerReward(
        { email: 'invitee@example.com', lang: 'en' },
        'revoked',
        [{ ...prize, serial: 10 }],
      );

      expect(sent[0].html).toContain('fully refunded');
      expect(sent[0].html).toContain(
        'Customer No. 10 of All stores: 1,200 Cat Treats',
      );
    });
  });

  describe('sendMemberTierRetentionReminder', () => {
    const remind = (userId: string) =>
      service.sendMemberTierRetentionReminder({
        expiresAt: new Date('2027-01-21T15:59:59.999Z'),
        points: 30,
        tier: 'silver',
        userId,
      });

    beforeAll(async () => {
      const members = [
        { id: 'tier-subscribed' },
        { id: 'tier-unsubscribed', emailSubscribed: false },
        { id: 'tier-unverified', emailVerified: false },
        { id: 'tier-banned', banned: true },
      ];
      await db.insert(schema.user).values(
        members.map((member) => ({
          email: `${member.id}@example.com`,
          emailSubscribed: true,
          emailVerified: true,
          firstName: 'Ann',
          name: 'Ann',
          ...member,
        })),
      );
    });

    it('寫還差的點數與約當消費，附免登入取消訂閱連結', async () => {
      await expect(remind('tier-subscribed')).resolves.toBe(true);

      expect(sent[0].subject).toBe('再獲得 30 個貓罐頭，即可保留成貓資格');
      expect(sent[0].html).toContain('2027年1月21日');
      expect(sent[0].html).toContain('約消費 $1,500');
      expect(sent[0].html).toMatch(
        /href="http:\/\/localhost:3000\/zh-TW\/unsubscribe\?token=[^"]+"[^>]*>取消訂閱</,
      );
    });

    it('附信箱一鍵取消訂閱的標頭，連結取消的就是收件的會員', async () => {
      await remind('tier-subscribed');

      const { headers } = vi.mocked(sendMail).mock.lastCall![0] as {
        headers: Record<string, string>;
      };
      expect(headers['List-Unsubscribe-Post']).toBe(
        'List-Unsubscribe=One-Click',
      );
      const url = new URL(headers['List-Unsubscribe'].slice(1, -1));
      expect(url.origin + url.pathname).toBe(
        'http://localhost:3001/api/email-subscriptions/unsubscribe',
      );

      await service.unsubscribe(url.searchParams.get('token')!);
      await expect(remind('tier-subscribed')).resolves.toBe(false);
      await service.unsubscribe(url.searchParams.get('token')!);

      await db
        .update(schema.user)
        .set({ emailSubscribed: true })
        .where(eq(schema.user.id, 'tier-subscribed'));
    });

    it('連結被改過時不動任何會員', async () => {
      await expect(
        service.unsubscribe(
          `${Buffer.from('tier-subscribed').toString('base64url')}.x`,
        ),
      ).rejects.toMatchObject({
        response: { code: 'unsubscribeLinkInvalid' },
      });
      await expect(remind('tier-subscribed')).resolves.toBe(true);
    });

    describe('會員通知信', () => {
      const campaign = {
        actionLabel: { ja: 'メニュー', 'zh-TW': '看菜單' },
        actionPath: '/order/pickup/dayuan',
        body: { ja: '開店しました', 'zh-TW': '大園店開幕了\n\n<b>歡迎</b>' },
        subject: { ja: '開店のお知らせ', 'zh-TW': '開幕通知' },
      };
      const self = { email: 'admin@example.com', id: 'admin' };

      it('依會員語言寄，內文逐行成段並跳脫 HTML', async () => {
        await expect(
          service.sendEmailCampaign('tier-subscribed', campaign),
        ).resolves.toBe(true);

        expect(sent[0].subject).toBe('開幕通知');
        expect(sent[0].html).toMatch(/<p[^>]*>\s*大園店開幕了\s*<\/p>/);
        expect(sent[0].html).toContain('&lt;b&gt;歡迎&lt;/b&gt;');
        expect(sent[0].html).toContain(
          'http://localhost:3000/zh-TW/order/pickup/dayuan',
        );
        expect(sent[0].html).toContain('看菜單');
      });

      it.each(['tier-unsubscribed', 'tier-unverified', 'tier-banned'])(
        '%s 不寄',
        async (userId) => {
          await expect(
            service.sendEmailCampaign(userId, campaign),
          ).resolves.toBe(false);
          expect(sent).toEqual([]);
        },
      );

      it('測試信標明是測試，沒寫的語言用繁體中文', async () => {
        await service.sendEmailCampaignTest(self, campaign, 'ja');
        await service.sendEmailCampaignTest(
          self,
          { ...campaign, actionLabel: null, actionPath: null },
          'en',
        );

        expect(sent[0].subject).toContain('開店のお知らせ');
        expect(sent[0].subject).not.toBe('開店のお知らせ');
        expect(sent[1].subject).toContain('開幕通知');
        expect(sent[1].html).toContain('大園店開幕了');
        expect(sent[1].html).not.toContain('看菜單');
      });
    });

    it.each(['tier-unsubscribed', 'tier-unverified', 'tier-banned'])(
      '%s 不寄',
      async (userId) => {
        await expect(remind(userId)).resolves.toBe(false);
        expect(sent).toEqual([]);
      },
    );
  });

  describe('sendNameRejected', () => {
    it('用會員的 lang，附個人資料設定連結', async () => {
      await service.sendNameRejected({
        email: 'invitee@example.com',
        lang: 'ja',
      });

      expect(sendMail).toHaveBeenLastCalledWith(
        expect.objectContaining({ to: 'invitee@example.com' }),
      );
      expect(sent[0].subject).toBe('会員名の変更をお願いします');
      expect(sent[0].html).toContain(
        'href="http://localhost:3000/ja/auth/settings"',
      );
    });

    it('寄送失敗時往外丟遮罩後的錯誤', async () => {
      vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

      await expect(
        service.sendNameRejected({ email: 'invitee@example.com', lang: 'ja' }),
      ).rejects.toThrow(
        "Failed to send name-rejected email to i***@example.com: Can't send mail - all recipients were rejected: 550 <a***@example.com>",
      );
    });
  });

  it('出勤通知寄送失敗時往外丟遮罩後的錯誤', async () => {
    vi.mocked(sendMail).mockRejectedValueOnce(smtpError());

    await expect(
      service.sendMissingClockOut({
        recipient: { email: 'ann@example.com', lang: 'en' },
        organizationName: 'Biru',
        path: '/attendance',
        startsAt: new Date('2026-11-01T01:00:00Z'),
        endsAt: new Date('2026-11-01T09:00:00Z'),
      }),
    ).rejects.toThrow(
      "Failed to send attendance-notification email to a***@example.com: Can't send mail - all recipients were rejected: 550 <a***@example.com>",
    );
  });

  it('平台總覽逐店列出前一日比較、尖峰、熱銷、每筆補扣點、低庫存與今天到期、已過期的食材，統計失敗的門市註明無法取得', async () => {
    const sales = {
      current: { orders: 0, revenue: 0 },
      previous: { orders: 0, revenue: 0 },
      peakHour: { hour: 0, orders: 0 },
      refundedOrders: 0,
      topItems: [],
    };
    const store = {
      currency: 'TWD',
      path: '/dashboard',
      pointAdjustments: [],
      lowReviews: [],
      reviewsPath: '/orders/reviews?organization=biru',
      lowStock: [],
      expiringToday: [],
      expired: [],
    };

    await service.sendPlatformDailyDigest({
      recipient: { email: 'root@example.com', lang: 'zh-TW' },
      date: new Date('2026-10-21T16:00:00Z'),
      path: '/organizations',
      sweptImages: 0,
      payrollData: { issues: [], path: '/payroll-rule-sets' },
      stores: [
        {
          ...store,
          organizationName: 'Biru',
          sales: {
            current: { orders: 2, revenue: 300 },
            previous: { orders: 1, revenue: 150 },
            peakHour: { hour: 14, orders: 2 },
            refundedOrders: 1,
            topItems: [
              { name: '拿鐵', sold: 2 },
              { name: '摩卡', sold: 1 },
            ],
          },
          pointAdjustments: [
            { adjuster: 'Ann', member: 'Bob', points: 50, reason: '補登' },
            { adjuster: null, member: 'Bob', points: -20, reason: null },
            {
              adjuster: 'Ann',
              member: '$t(mail.platform_daily_digest.title)',
              points: 10,
              reason: '$t(mail.platform_daily_digest.action)',
            },
          ],
          lowReviews: [
            {
              orderNumber: 'A001',
              rating: 1,
              comment: '<b>太冰</b> $t(mail.platform_daily_digest.title)',
            },
            { orderNumber: 'A002', rating: 2, comment: null },
          ],
        },
        {
          ...store,
          organizationName: 'Other',
          sales,
          lowStock: [
            {
              name: '鮮奶',
              inventoryLevel: '100',
              lowStockThreshold: '500',
              unitCode: 'MLT',
              supplierName: '鮮奶坊',
            },
            {
              name: '糖',
              inventoryLevel: '0',
              lowStockThreshold: '1',
              unitCode: 'KGM',
              supplierName: null,
            },
          ],
        },
        {
          ...store,
          organizationName: 'Failed',
          sales: null,
          lowStock: [
            {
              name: '燕麥奶',
              inventoryLevel: '0',
              lowStockThreshold: '1',
              unitCode: 'LTR',
              supplierName: null,
            },
          ],
          expiringToday: [{ name: '鮮奶', quantity: 1000, unitCode: 'MLT' }],
          expired: [
            { name: '可頌', quantity: 3, unitCode: 'H87' },
            { name: '奶油', quantity: 0.25, unitCode: 'KGM' },
          ],
        },
      ],
    });

    expect(sent[0].html).toMatch(
      /<a href="[^"]*\/zh-TW\/orders\/reviews\?organization=biru"[^>]*>低分回饋：2 則<\/a>/,
    );
    const items = [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(
      ([, item]) => item.replace(/<[^>]+>/g, '').trim(),
    );
    expect(items).toEqual([
      '營收：$300（前一日 $150）',
      '訂單：2 筆（前一日 1 筆）',
      '客單價：$150',
      '尖峰時段：14:00–15:00（2 筆）',
      '退款：1 筆',
      '熱銷品項：拿鐵 2 份和摩卡 1 份',
      '貓罐頭人工調整：3 筆，合計 +40 個',
      'Ann 為 Bob 調整 +50 個貓罐頭：補登',
      '— 為 Bob 調整 -20 個貓罐頭：',
      'Ann 為 $t(mail.platform_daily_digest.title) 調整 +10 個貓罐頭：$t(mail.platform_daily_digest.action)',
      '低分回饋：2 則',
      '訂單 A001：1 星，&lt;b&gt;太冰&lt;/b&gt; $t(mail.platform_daily_digest.title)',
      '訂單 A002：2 星',
      '營收：$0（前一日 $0）',
      '訂單：0 筆（前一日 0 筆）',
      '退款：0 筆',
      '目前低庫存食材：2 項',
      '鮮奶：剩 100 mL（警示量 500 mL，缺 400 mL），供應商：鮮奶坊',
      '糖：剩 0 kg（警示量 1 kg，缺 1 kg），供應商：未指定供應商',
      '這家門市的營業統計暫時無法取得，請到儀表板查看。',
      '目前低庫存食材：1 項',
      '燕麥奶：剩 0 L（警示量 1 L，缺 1 L），供應商：未指定供應商',
      '今天到期食材：1 項',
      '鮮奶：1,000 mL',
      '已過期食材：2 項',
      '可頌：3 個',
      '奶油：0.25 kg',
    ]);
  });

  it('當天只有買預購券的訂單時，兩份摘要都不列尖峰時段', async () => {
    const sales = {
      current: { orders: 1, revenue: 500 },
      peakHour: { hour: 0, orders: 0 },
      previous: { orders: 0, revenue: 0 },
      refundedOrders: 0,
      topItems: [],
    };
    const digest = {
      date: new Date('2026-10-21T16:00:00Z'),
      path: '/dashboard',
      recipient: { email: 'owner@example.com', lang: 'zh-TW' as const },
    };

    await service.sendDailySalesDigest({
      ...digest,
      ...sales,
      currency: 'TWD',
      lowReviews: [],
      organizationName: 'Biru',
      pointAdjustments: [],
      reviewsPath: '/orders/reviews?organization=biru',
    });
    await service.sendPlatformDailyDigest({
      ...digest,
      payrollData: { issues: [], path: '/payroll-rule-sets' },
      stores: [
        {
          currency: 'TWD',
          expired: [],
          expiringToday: [],
          lowReviews: [],
          lowStock: [],
          organizationName: 'Biru',
          path: '/dashboard',
          pointAdjustments: [],
          reviewsPath: '/orders/reviews?organization=biru',
          sales,
        },
      ],
      sweptImages: 0,
    });

    expect(sent).toHaveLength(2);
    for (const { html } of sent) {
      expect(html).toContain('訂單：1 筆');
      expect(html).not.toContain('尖峰時段');
    }
  });

  it('門市摘要的低分回饋最多列 10 則、留言最多 100 字，其餘以則數提示', async () => {
    const longComment = `${'太'.repeat(99)}👍🏽多出來的字`;
    await service.sendDailySalesDigest({
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      date: new Date('2026-10-21T16:00:00Z'),
      path: '/dashboard',
      current: { orders: 0, revenue: 0 },
      previous: { orders: 0, revenue: 0 },
      peakHour: { hour: 0, orders: 0 },
      pointAdjustments: [],
      lowReviews: [
        { orderNumber: 'A000', rating: 1, comment: longComment },
        ...Array.from({ length: 11 }, (_, index) => ({
          orderNumber: `A${String(index + 1).padStart(3, '0')}`,
          rating: 2,
          comment: null,
        })),
      ],
      reviewsPath: '/orders/reviews?organization=biru',
      refundedOrders: 0,
      topItems: [],
    });

    const items = [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)]
      .map(([, item]) => item.trim())
      .filter((item) => item.startsWith('訂單 ') || item.startsWith('另有'));
    expect(items).toEqual([
      `訂單 A000：1 星，${'太'.repeat(99)}👍🏽…`,
      ...Array.from(
        { length: 9 },
        (_, index) => `訂單 A${String(index + 1).padStart(3, '0')}：2 星`,
      ),
      '另有 2 則，請到「訂單回饋」頁查看',
    ]);
  });

  it('平台總覽在門市之後列出清除的孤兒圖片數，沒有門市時改用沒有門市的說明', async () => {
    await service.sendPlatformDailyDigest({
      recipient: { email: 'root@example.com', lang: 'zh-TW' },
      date: new Date('2026-10-21T16:00:00Z'),
      path: '/organizations',
      sweptImages: 2,
      payrollData: { issues: [], path: '/payroll-rule-sets' },
      stores: [],
    });

    expect(sent[0].html).toContain(
      '沒有門市有營業、貓罐頭調整或低分回饋，目前也沒有低庫存、今天到期或已過期的食材。',
    );
    expect(
      [...sent[0].html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].map(([, heading]) =>
        heading.trim(),
      ),
    ).toEqual(['圖片儲存空間']);
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual(['已刪除超過 7 天沒有任何資料使用的圖片：2 張']);
  });

  it('平台總覽列出薪資官方資料的問題，並連到薪資規則集頁', async () => {
    await service.sendPlatformDailyDigest({
      recipient: { email: 'root@example.com', lang: 'zh-TW' },
      date: new Date('2026-10-21T16:00:00Z'),
      path: '/organizations',
      sweptImages: 0,
      payrollData: {
        issues: [
          { kind: 'rulesUnchecked' },
          { kind: 'minimumWageUnconfirmed', periods: ['2027-01'] },
          { kind: 'holidaysMissing', years: ['2026', '2027'] },
          {
            kind: 'yearlyItemsOutdated',
            year: '2027',
            items: ['withholdingTable', 'healthGrades'],
          },
        ],
        path: '/payroll-rule-sets',
      },
      stores: [],
    });

    expect(sent[0].html).toMatch(
      /href="[^"]*\/zh-TW\/payroll-rule-sets"[^>]*>薪資官方資料</,
    );
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.replace(/<[^>]+>/g, '').trim(),
      ),
    ).toEqual([
      '薪資規則集最新一期尚未完成與政府資料的核對。完成前，還沒核對過的月份無法產生可發布的薪資草稿。',
      '2027-01 起的每小時最低工資尚未確認，請依勞動部公告填入。',
      '還沒有 2026和2027 年的國定假日資料，該年無法排班與計薪。',
      '還沒有 2027 年的薪資所得扣繳稅額表，請依財政部公告更新系統。更新前，依稅額表扣繳的薪資單無法發布。',
      '健保投保金額分級表還沒有配合 2027 年的最低工資更新，政府資料上架後系統會自動更新。',
    ]);
    expect(sent[0].html).toContain('href="https://data.gov.tw/dataset/20251"');
  });

  it('門市低庫存摘要在供應商分組後列出今天到期與已過期的食材', async () => {
    await service.sendLowStockDigest({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      path: '/inventory/ingredients?organization=biru&lowStock=true',
      ingredients: [
        {
          name: '鮮奶',
          inventoryLevel: '100',
          lowStockThreshold: '500',
          unitCode: 'MLT',
          supplierId: 'dairy',
          supplierName: '鮮奶坊',
        },
      ],
      expiringToday: [{ name: '鮮奶', quantity: 100, unitCode: 'MLT' }],
      expired: [{ name: '可頌', quantity: 3, unitCode: 'H87' }],
    });

    expect(sent[0].subject).toBe('Biru：1 項食材低於警示量');
    expect(sent[0].html).toContain('今天到期：1 項，請優先使用');
    expect(sent[0].html).toContain('已過期：1 項，請確認已丟棄');
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '鮮奶：剩 100 mL（警示量 500 mL，缺 400 mL）',
      '鮮奶：100 mL',
      '可頌：3 個',
    ]);
  });

  it('門市沒有低庫存食材時以效期提醒的主旨與說明寄出', async () => {
    await service.sendLowStockDigest({
      recipient: { email: 'ann@example.com', lang: 'en' },
      organizationName: 'Biru',
      path: '/inventory/ingredients?organization=biru',
      ingredients: [],
      expiringToday: [{ name: 'Milk', quantity: 100, unitCode: 'MLT' }],
      expired: [
        { name: 'Milk', quantity: 50, unitCode: 'MLT' },
        { name: 'Croissant', quantity: 3, unitCode: 'H87' },
      ],
    });

    expect(sent[0].subject).toBe(
      'Biru: 2 ingredients expiring today or expired',
    );
    expect(sent[0].html).toContain('Ingredient expiry reminder');
    expect(sent[0].html).toContain('View ingredients');
    expect(sent[0].html).not.toContain('low-stock');
  });

  it('食材報價變動摘要把漲價與降價分組，列出新報價與單位價格變動率', async () => {
    await service.sendPriceChangeDigest({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/inventory/ingredients?organization=biru',
      threshold: 0.1,
      ingredients: [
        {
          name: '鮮奶',
          price: '112.00',
          eligibleQuantity: '1000.000',
          eligibleQuantityUnitCode: 'MLT',
          changeRate: 0.125,
        },
        {
          name: '咖啡豆',
          price: '450.50',
          eligibleQuantity: '1.000',
          eligibleQuantityUnitCode: 'KGM',
          changeRate: -0.1,
        },
      ],
    });

    expect(sent[0].subject).toBe('Biru：2 項食材報價變動 10% 以上');
    expect(
      [...sent[0].html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].map(([, heading]) =>
        heading.trim(),
      ),
    ).toEqual(['漲價：1 項', '降價：1 項']);
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '鮮奶：$112／1,000 mL（單位價格變動 +12.5%）',
      '咖啡豆：$450.50／1 kg（單位價格變動 -10%）',
    ]);
  });

  it('設備保養提醒把已逾期、今天到期與 7 天內到期分組，以台灣時間的日期列出到期日，達到使用量週期的列出出餐份數', async () => {
    await service.sendMaintenanceDigest({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      path: '/dashboard?organization=biru',
      overdue: [
        {
          equipmentName: '咖啡機',
          name: '除垢',
          dueAt: new Date('2026-11-30T16:30:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
        {
          equipmentName: '咖啡機',
          name: '換濾心',
          dueAt: null,
          intervalServings: 3000,
          servingsSinceLast: 3012,
        },
      ],
      dueToday: [
        {
          equipmentName: '磨豆機',
          name: '清刀盤',
          dueAt: new Date('2026-12-09T03:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
      ],
      dueSoon: [
        {
          equipmentName: '製冰機',
          name: '清洗濾網',
          dueAt: new Date('2026-12-12T00:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
      ],
    });

    expect(sent[0].subject).toBe('Biru：4 項設備保養已逾期或將在 7 天內到期');
    expect(
      [...sent[0].html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].map(([, heading]) =>
        heading.trim(),
      ),
    ).toEqual(['已逾期：2 項', '今天到期：1 項', '7 天內到期：1 項']);
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '咖啡機：除垢（到期日 2026年12月1日）',
      '咖啡機：換濾心（上次保養後已出餐 3012 份，週期 3000 份）',
      '磨豆機：清刀盤（到期日 2026年12月9日）',
      '製冰機：清洗濾網（到期日 2026年12月12日）',
    ]);
  });

  it('應付貨款提醒把已逾期與即將到期分組，列出供應商、金額、付款期限與發票', async () => {
    await service.sendSupplierBillDigest({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/inventory/supplier-bills?organization=biru',
      overdue: [
        {
          supplierName: '牧場',
          invoiceNumber: 'AB12345678',
          totalAmount: '1050.00',
          dueOn: '2026-12-01',
        },
      ],
      dueSoon: [
        {
          supplierName: '麵粉廠',
          invoiceNumber: null,
          totalAmount: '300.00',
          dueOn: '2026-12-12',
        },
      ],
    });

    expect(sent[0].subject).toBe('Biru：2 筆貨款已逾期或將在 3 天內到期');
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '牧場：$1,050（付款期限 2026年12月1日，發票 AB12345678）',
      '麵粉廠：$300（付款期限 2026年12月12日）',
    ]);
  });

  it('健康檢查與衛生訓練提醒只列員工與過去未滿的年度，不寫健康檢查的日期', async () => {
    const amy = { name: '王小美', email: 'amy@example.com' };
    await service.sendFoodHygieneDigest({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      path: '/attendance/settings/employees?organization=biru',
      count: 1,
      healthCheckInvalid: [],
      healthCheckExpiring: [amy],
      hygieneTrainingInvalid: [amy],
      hygieneTrainingExpiring: [],
      missedYears: [
        { ...amy, from: '2025-12-01', to: '2026-11-30', minutes: 90 },
      ],
    });

    expect(sent[0].subject).toBe('Biru：1 位員工的健康檢查或衛生訓練需要處理');
    expect(
      [...sent[0].html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].map(([, heading]) =>
        heading.trim(),
      ),
    ).toEqual([
      '健康檢查 30 天內到期：1 位',
      '衛生訓練時數不足：1 位',
      '過去時數未滿的年度',
    ]);
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '王小美（amy@example.com）',
      '王小美（amy@example.com）',
      '王小美（amy@example.com）：2025/12/1至2026/11/30，1.5 小時',
    ]);
  });

  it('員工伙食超額提醒列出每位員工的成本與超過的金額', async () => {
    await service.sendStaffMealLimitReminder({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=staffMeals&month=2026-10',
      month: new Date('2026-09-30T16:00:00Z'),
      limit: 3000,
      employees: [{ name: '王小美', cost: 3120.5, nonDeductible: 120.5 }],
    });

    expect(sent[0].subject).toBe(
      'Biru：2026年10月 有 1 位員工的伙食超過 $3,000',
    );
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual(['王小美：成本 $3,120.50，超過 $120.50']);
    expect(sent[0].html).toContain('營所稅申報時不可列為費用');
    expect(sent[0].html).toContain('查看員工伙食');
  });

  it('合作碼用量異常通知列出昨天的次數與平常的平均', async () => {
    await service.sendPartnerUsageAlert({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: null,
      path: '/partners/list/amy',
      date: new Date('2027-01-30T16:00:00Z'),
      codes: [{ average: 1.25, code: 'AMY', partnerName: '小美', uses: 12 }],
    });

    expect(sent[0].subject).toBe(
      'Biru Coffee：2027年1月31日 合作碼的用量異常暴增',
    );
    expect(sent[0].html).toContain('AMY（小美）：12 次，平常每天平均 1.3 次');
    expect(sent[0].html).toContain('查看合作成效');
  });

  it('自行退款次數通知列出每位會員的次數與金額', async () => {
    await service.sendSelfRefundAlert({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      currency: 'TWD',
      customers: [
        { amount: 1500, contact: 'amy@example.com', name: '小美', refunds: 3 },
      ],
      kind: 'prepaid',
      total: 10,
    });

    expect(sent[0].subject).toBe('今天已有 10 次顧客自行退寄杯與餐券');
    expect(sent[0].html).toContain('小美（amy@example.com）：3 次，共 $1,500');
    expect(sent[0].html).toContain('/zh-TW/prepaid/purchases');

    await service.sendSelfRefundAlert({
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      currency: 'TWD',
      customers: [
        { amount: 300, contact: '+886912345678', name: '小美', refunds: 3 },
      ],
      kind: 'order',
      total: 10,
    });

    expect(sent[1].subject).toBe(
      '今天已有 10 張線上自取訂單由顧客自行取消並退款',
    );
    expect(sent[1].html).toContain('小美（+886912345678）：3 張，共 $300');
    expect(sent[1].html).toContain('/zh-TW/orders/list');
  });

  it('發票申報提醒列出上一期的摘要與最多 10 筆異常（沒有訂單編號時印取餐號碼），主旨帶期別與台灣時間的申報期限', async () => {
    await service.sendInvoiceFilingReminder({
      closedInSystem: false,
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=invoices&period=2026-11',
      deadline: new Date('2027-01-14T16:00:00Z'),
      report: {
        period: '2026-11',
        since: new Date('2026-10-31T16:00:00Z'),
        until: new Date('2026-12-31T16:00:00Z'),
        stores: [{ name: 'Biru', slug: 'biru' }],
        issued: { count: 7, amount: 1555, tax: 74 },
        deemedSales: { count: 0, amount: 0, tax: 0 },
        voided: { count: 1, amount: 210, tax: 10 },
        allowances: { count: 1, amount: 300, tax: 14 },
        net: { amount: 1045, tax: 50 },
        reconciliation: null,
        anomalies: Array.from({ length: 12 }, (_, index) => ({
          organizationSlug: 'biru',
          orderId: `order-${index}`,
          confirmationNumber: index === 1 ? null : `BIRU${index + 1}`,
          orderNumber: String(index + 1),
          total: 100,
          countedAt: new Date('2026-11-05T02:00:00Z'),
          kind: index === 0 ? 'refundInvoiceFailed' : 'notIssued',
          invoiceStatus: null,
          refundId: null,
          error: null,
        })),
      },
    });

    expect(sent[0].subject).toBe(
      'Biru：2026/11至2026/12 發票申報提醒，請於 2027年1月15日 前完成申報',
    );
    expect(
      [...sent[0].html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)].map(([, heading]) =>
        heading.trim(),
      ),
    ).toEqual(['摘要', '待處理異常：12 筆']);
    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '開立：7 張，$1,555',
      '其中作廢：1 張，$210',
      '折讓：1 張，$300',
      '淨額：$1,045（稅額 $50）',
      '訂單 BIRU1：退款發票處理失敗',
      '訂單 2：未開立發票',
      ...Array.from(
        { length: 8 },
        (_, index) => `訂單 BIRU${index + 3}：未開立發票`,
      ),
      '另有 2 筆',
    ]);
    expect(sent[0].html).toContain('查看發票報表');
    expect(sent[0].html).toContain(
      '再到財政部電子發票整合服務平台下載媒體申報檔（也可交由會計師下載），最遲於 2027年1月15日 前完成營業稅申報（遇假日順延）',
    );
    expect(sent[0].html).not.toContain('零申報');
  });

  it('期內沒有開立發票或折讓時，發票申報提醒註明仍須零申報', async () => {
    const zero = { count: 0, amount: 0, tax: 0 };
    await service.sendInvoiceFilingReminder({
      closedInSystem: true,
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=invoices&period=2026-11',
      deadline: new Date('2027-01-14T16:00:00Z'),
      report: {
        period: '2026-11',
        since: new Date('2026-10-31T16:00:00Z'),
        until: new Date('2026-12-31T16:00:00Z'),
        stores: [{ name: 'Biru', slug: 'biru' }],
        issued: zero,
        deemedSales: zero,
        voided: zero,
        allowances: zero,
        net: { amount: 0, tax: 0 },
        reconciliation: null,
        anomalies: [],
      },
    });

    expect(
      [...sent[0].html.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        item.trim(),
      ),
    ).toEqual([
      '開立：0 張，$0',
      '其中作廢：0 張，$0',
      '折讓：0 張，$0',
      '淨額：$0（稅額 $0）',
      '本期沒有開立發票或折讓，仍須辦理零申報。',
      'Biru 在系統裡已停業。已向國稅局核備停業或註銷稅籍時，請到後台門市的「稅籍」頁填上日期，之後就不會再寄這封信。',
    ]);
  });

  it('期內沒有開立發票但有未開立的已付款訂單時，不寫零申報', async () => {
    const zero = { count: 0, amount: 0, tax: 0 };
    await service.sendInvoiceFilingReminder({
      closedInSystem: false,
      recipient: { email: 'ann@example.com', lang: 'zh-TW' },
      organizationName: 'Biru',
      currency: 'TWD',
      path: '/reports?organization=biru&tab=invoices&period=2026-11',
      deadline: new Date('2027-01-14T16:00:00Z'),
      report: {
        period: '2026-11',
        since: new Date('2026-10-31T16:00:00Z'),
        until: new Date('2026-12-31T16:00:00Z'),
        stores: [{ name: 'Biru', slug: 'biru' }],
        issued: zero,
        deemedSales: zero,
        voided: zero,
        allowances: zero,
        net: { amount: 0, tax: 0 },
        reconciliation: null,
        anomalies: [
          {
            organizationSlug: 'biru',
            orderId: 'order-1',
            confirmationNumber: 'BIRU1',
            orderNumber: '1',
            total: 80,
            countedAt: new Date('2026-12-05T02:00:00Z'),
            kind: 'notIssued',
            invoiceStatus: null,
            refundId: null,
            error: null,
          },
        ],
      },
    });

    expect(sent[0].html).toContain('訂單 BIRU1：未開立發票');
    expect(sent[0].html).not.toContain('零申報');
  });

  it('測試信用請求者的 lang', async () => {
    await service.sendTestEmail({ email: 'ann@example.com' }, 'ja');
    await service.sendTestEmail({ email: 'ann@example.com' }, undefined);

    expect(sent.map(({ subject }) => subject)).toEqual([
      'Biru Coffee SMTP テスト',
      'Biru Coffee SMTP 測試',
    ]);
    expect(sent[0].html).toContain('SMTP の設定は正しく行われています');
  });

  const user = { email: 'ann@example.com', name: 'Ann', lang: 'ja' as const };

  type AccountMail = (
    args: { token: string; url: string },
    request: Request,
  ) => Promise<void>;

  type AccountNotice = (request: Request) => Promise<void>;

  it.each<[string, string, AccountMail]>([
    [
      'sendVerificationEmail',
      'verify-email',
      (args, req) => service.sendVerificationEmail({ user, ...args }, req),
    ],
    [
      'sendResetPassword',
      'reset-password',
      (args, req) => service.sendResetPassword({ user, ...args }, req),
    ],
    [
      'sendDeleteAccountVerification',
      'delete-account',
      (args, req) =>
        service.sendDeleteAccountVerification({ user, ...args }, req),
    ],
    [
      'sendChangeEmailConfirmation',
      'verify-email',
      (args, req) =>
        service.sendChangeEmailConfirmation(
          { user, newEmail: 'new@example.com', ...args },
          req,
        ),
    ],
  ])(
    '%s 連到前台 %s 頁，callbackURL 帶成 redirectTo',
    async (_, page, send) => {
      for (const query of ['', '&callbackURL=%2Fja%2Fauth%2Forders'])
        await send(
          {
            token: 't',
            url: `http://localhost:3001/api/auth/x?token=t${query}`,
          },
          request(),
        );

      expect(
        vi
          .mocked(sendMail)
          .mock.calls.slice(-2)
          .map(([{ context }]) => context?.url),
      ).toEqual([
        `http://localhost:3000/ja/auth/${page}?email=ann%40example.com&token=t`,
        `http://localhost:3000/ja/auth/${page}?email=ann%40example.com&token=t&redirectTo=%2Fja%2Fauth%2Forders`,
      ]);
    },
  );

  it.each<[string, string, Record<string, string>, AccountNotice]>([
    [
      'afterEmailVerification',
      'after-email-verification',
      { url: 'http://localhost:3000/ja' },
      (req) => service.afterEmailVerification({ user }, req),
    ],
    [
      'onExistingUserSignUp',
      'on-existing-user-sign-up',
      { sign_in_url: 'http://localhost:3000/ja/auth/sign-in' },
      (req) => service.onExistingUserSignUp({ user }, req),
    ],
    [
      'onPasswordReset',
      'on-password-reset',
      { sign_in_url: 'http://localhost:3000/ja/auth/sign-in' },
      (req) => service.onPasswordReset({ user }, req),
    ],
    [
      'sendTwoFactorOtp',
      'send-two-factor-otp',
      { otp: '012345' },
      (req) => service.sendTwoFactorOtp({ user, otp: '012345' }, req),
    ],
  ])('%s 寄出 %s 與共用的帳號信內容', async (_, template, extra, send) => {
    await send(request());

    expect(vi.mocked(sendMail).mock.calls.at(-1)?.[0]).toMatchObject({
      to: 'ann@example.com',
      template,
      context: {
        browser_name: '不明',
        home_url: 'http://localhost:3000/ja',
        i18nLang: 'ja',
        name: 'Ann',
        operating_system: '不明',
        productName: 'Biru Coffee',
        support_url: 'mailto:support@example.com',
        ...extra,
      },
    });
  });

  it.each<[Language, string, string]>([
    ['en', 'Your Biru Coffee verification code', 'valid for 3 minutes'],
    ['ja', 'Biru Coffee の認証コード', '有効期限は3分'],
    ['ko', 'Biru Coffee 인증 코드', '3분 동안 유효'],
    ['zh-CN', '您的 Biru Coffee 验证码', '有效期为 3 分钟'],
    ['zh-TW', '您的 Biru Coffee 驗證碼', '有效期為 3 分鐘'],
  ])(
    '兩步驟驗證碼信用收件人的 %s 寫出驗證碼與有效時間',
    async (lang, subject, expiry) => {
      const sendOTP: NonNullable<OTPOptions['sendOTP']> = (
        { user, otp },
        ctx,
      ) => service.sendTwoFactorOtp({ user, otp }, ctx?.request);
      const member = {
        id: 'ann',
        createdAt: new Date(),
        updatedAt: new Date(),
        email: 'ann@example.com',
        emailVerified: true,
        lang,
        name: 'Ann',
        twoFactorEnabled: true,
      };

      await sendOTP({ user: member, otp: '012345' });

      expect(sent[0].subject).toBe(subject);
      expect(sent[0].html).toContain('012345');
      expect(sent[0].html).toContain(expiry);
      expect(sent[0].html).toContain('href="mailto:support@example.com"');
    },
  );

  it.each<[Language, string, string]>([
    [
      'en',
      'Two-step verification for your Biru Coffee account has been reset',
      'An administrator reset two-step verification',
    ],
    [
      'ja',
      'Biru Coffee の2段階認証がリセットされました',
      '管理者が Biru Coffee アカウントの2段階認証をリセットしました',
    ],
    [
      'ko',
      'Biru Coffee 2단계 인증이 재설정되었습니다',
      '관리자가 Biru Coffee 계정의 2단계 인증을 재설정했습니다',
    ],
    ['zh-CN', '您的 Biru Coffee 两步验证已重置', '管理员已重置您 Biru Coffee'],
    [
      'zh-TW',
      '您的 Biru Coffee 兩步驟驗證已重設',
      '管理員已重設您 Biru Coffee',
    ],
  ])(
    '重設兩步驟驗證的通知信用收件人的 %s 寄出',
    async (lang, subject, intro) => {
      await service.onTwoFactorReset({
        user: { email: 'ann@example.com', lang, name: 'Ann' },
      });

      expect(vi.mocked(sendMail).mock.calls.at(-1)?.[0].to).toBe(
        'ann@example.com',
      );
      expect(sent[0].subject).toBe(subject);
      expect(sent[0].html).toContain(intro);
      expect(sent[0].html).toContain(
        `href="http://localhost:3000/${lang}/auth/settings"`,
      );
      expect(sent[0].html).toContain('href="mailto:support@example.com"');
      expect(sent[0].html).not.toContain('mail.on_two_factor_reset');
    },
  );

  it('better-auth 的連結無法解析時不寄信', async () => {
    const calls = vi.mocked(sendMail).mock.calls.length;

    await expect(
      service.sendResetPassword(
        { user, token: 't', url: 'not a url' },
        request(),
      ),
    ).rejects.toThrow(TypeError);
    expect(vi.mocked(sendMail).mock.calls).toHaveLength(calls);
  });

  it('門市公休退款信用會員的語系，附上跳脫後的門市說明、門市幣別的退款金額與 24 小時制取餐時間；訪客用預設語系', async () => {
    const order = {
      amount: '120.00',
      awaitingOnlinePayment: false,
      currency: 'TWD',
      email: 'amy@example.com',
      note: '<b>颱風</b>',
      orderNumber: 'A-001',
      organizationName: 'Biru',
      pickupTime: new Date('2026-11-21T04:30:00Z'),
    };

    await service.sendOrderStoreClosed({
      ...order,
      currency: 'JPY',
      lang: 'en',
    });
    await service.sendOrderStoreClosed({ ...order, lang: null, note: null });

    expect(sent[0].subject).toBe(
      'Biru: order A-001 has been cancelled and refunded',
    );
    expect(sent[0].html).toContain('¥120');
    expect(sent[0].html).toContain('&lt;b&gt;颱風&lt;/b&gt;');
    expect(sent[0].html).toContain('href="http://localhost:3000/en"');
    expect(sent[1].html).toMatch(/2026\/11\/21\s12:30/);
    expect(sent[1].subject).toBe('Biru：訂單 A-001 已取消並退款');
    expect(sent[1].html).not.toContain('門市說明');
  });

  it.each(languagesEnum.enumValues)(
    '%s 的公休通知在訂單金額是 0 元時只說已取消，不提退款',
    async (lang) => {
      await service.sendOrderStoreClosed({
        amount: '0.00',
        awaitingOnlinePayment: false,
        currency: 'TWD',
        email: 'amy@example.com',
        lang,
        note: '颱風',
        orderNumber: 'A-001',
        organizationName: 'Biru',
        pickupTime: new Date('2026-11-21T04:30:00Z'),
      });

      expect(sent[0].subject).toContain('A-001');
      expect(sent[0].html).toContain('颱風');
      expect(sent[0].html).toMatch(/2026/);
      expect(`${sent[0].subject}${sent[0].html}`).not.toMatch(
        /\$|退款|refund|返金|환불/i,
      );
    },
  );

  it('公休取消未付款訂單的信同時寫明剛好付款會退回與門市說明', async () => {
    await service.sendOrderStoreClosed({
      amount: '0',
      awaitingOnlinePayment: true,
      currency: 'TWD',
      email: 'amy@example.com',
      lang: 'zh-TW',
      note: '颱風停業',
      orderNumber: 'A-001',
      organizationName: 'Biru',
      pickupTime: new Date('2026-11-21T04:30:00Z'),
    });

    expect(sent[0].subject).toBe('Biru：訂單 A-001 已取消');
    expect(sent[0].html).toContain('不營業');
    expect(sent[0].html).toContain(
      '款項會全額退回，並另外寄信通知您。門市說明：颱風停業',
    );
  });

  it('待退回款項的店長通知寫明退款平台、交易編號與金額，自動退刷失敗時附上綠界訊息', async () => {
    const alert = {
      amount: '120.00',
      currency: 'TWD',
      merchantTradeNo: 'PAY1',
      orderNumber: 'A-001',
      organizationName: 'Biru',
      refundReason: 'duplicate' as const,
      tradeNo: '2512220000001',
    };

    await service.sendUnmatchedPaymentRefund({
      alert: {
        ...alert,
        paymentMethod: 'Jkopay',
        refundError: null,
        refundStatus: 'manual',
      },
      path: '/orders/list?organization=biru',
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
    });
    await service.sendUnmatchedPaymentRefund({
      alert: {
        ...alert,
        paymentMethod: 'Credit',
        refundError: '<b>已關帳</b>',
        refundStatus: 'failed',
      },
      path: '/orders/list?organization=biru',
      recipient: { email: 'owner@example.com', lang: 'en' },
    });

    expect(sent[0].subject).toBe('Biru：訂單 A-001 有一筆款項要退回給顧客');
    expect(sent[0].html).toContain('街口支付商家後台');
    expect(sent[0].html).toContain('綠界交易編號：2512220000001');
    expect(sent[0].html).toContain('退款金額：$120');
    expect(sent[0].html).toContain('餐點先前已付款或重新下單，這筆是重複付款');
    expect(sent[0].html).not.toContain('綠界訊息');
    expect(sent[1].subject).toBe(
      'Biru: a payment for order A-001 needs to be refunded',
    );
    expect(sent[1].html).toContain('ECPay merchant dashboard');
    expect(sent[1].html).toContain('ECPay message: &lt;b&gt;已關帳&lt;/b&gt;');
  });

  it('發票未開立的店長通知附上綠界訊息與張數，沒有回覆時說明系統會自動補開', async () => {
    const alert = {
      merchantMissing: false,
      orderNumber: 'A-001',
      organizationName: 'Biru',
      unissued: 3,
    };

    await service.sendInvoiceIssueFailed({
      alert: { ...alert, rejection: '5070350 <b>字軌</b>' },
      path: '/orders/list?organization=biru',
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
    });
    await service.sendInvoiceIssueFailed({
      alert: { ...alert, rejection: null },
      path: '/orders/list?organization=biru',
      recipient: { email: 'owner@example.com', lang: 'en' },
    });

    await service.sendInvoiceIssueFailed({
      alert: { ...alert, merchantMissing: true, rejection: null },
      path: '/orders/list?organization=biru',
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
    });

    expect(sent[0].subject).toBe('Biru：訂單 A-001 的發票沒有開出來');
    expect(sent[0].html).toContain('未開立的發票：共 3 張');
    expect(sent[0].html).toContain('綠界訊息：5070350 &lt;b&gt;字軌&lt;/b&gt;');
    expect(sent[0].html).toContain('請先不要到綠界後台另外開立');
    expect(sent[1].html).not.toContain('ECPay message');
    expect(sent[1].html).toContain('if not, it is issued automatically');
    expect(sent[2].html).toContain('還沒有設定綠界發票特店');
    expect(sent[2].html).toContain('到後台的「綠界特店」頁');
    expect(sent[2].html).not.toContain('字軌與配號設定');
  });

  it('檢查表提醒列出每張表的進度與補填期限', async () => {
    const reminder = {
      checklists: [
        { filled: 0, name: '<b>開店</b>', total: 15 },
        { filled: 3, name: '打烊', total: 17 },
      ],
      deadline: new Date('2026-12-16T18:00:00Z'),
      organizationName: 'Biru',
      path: '/checklists/today?organization=biru',
    };

    await service.sendChecklistReminder({
      ...reminder,
      recipient: { email: 'owner@example.com', lang: 'zh-TW' },
    });
    await service.sendChecklistReminder({
      ...reminder,
      recipient: { email: 'amy@example.com', lang: 'en' },
    });

    expect(sent[0].subject).toBe('Biru：檢查表還沒填完');
    expect(sent[0].html).toContain('&lt;b&gt;開店&lt;/b&gt;：已填 0/15');
    expect(sent[0].html).toContain('打烊：已填 3/17');
    expect(sent[0].html).toContain('2026年12月17日 凌晨2:00');
    expect(sent[0].html).toContain('/zh-TW/checklists/today?organization=biru');
    expect(sent[1].subject).toBe('Biru: checklists not finished');
    expect(sent[1].html).toContain('Dec 17, 2026');
  });

  it('字軌通知依情況寫明期別、剩餘張數與處理方式', async () => {
    const recipient = { email: 'platform@example.com', lang: 'zh-TW' as const };
    const issue = {
      organizationName: 'Biru',
      period: '2026/11-12',
      reason: null,
      remaining: 0,
    };

    await service.sendInvoiceNumberRangeAlert({
      issue: { ...issue, kind: 'low', remaining: 120 },
      path: '/organizations',
      recipient,
    });
    await service.sendInvoiceNumberRangeAlert({
      issue: { ...issue, kind: 'nextTermMissing', period: '2027/01-02' },
      path: '/organizations',
      recipient,
    });
    await service.sendInvoiceNumberRangeAlert({
      issue: { ...issue, kind: 'syncFailed', reason: '<b>500</b>' },
      path: '/organizations',
      recipient,
    });

    expect(sent[0].subject).toBe('Biru：發票號碼快用完了');
    expect(sent[0].html).toContain('2026/11-12 的發票號碼只剩 120 張');
    expect(sent[0].html).toContain('增加本數');
    expect(sent[1].html).toContain('2027/01-02 還沒有啟用的字軌');
    expect(sent[1].html).toContain('雙月 18 日');
    expect(sent[2].html).toContain('錯誤訊息：&lt;b&gt;500&lt;/b&gt;');
  });

  it('付款退回通知寫明金額、付款方式與原因，並分成退回中與已退回', async () => {
    const notice = {
      amount: '120.00',
      currency: 'TWD',
      email: 'amy@example.com',
      orderNumber: 'A-001',
      organizationName: '<b>Biru</b>',
      path: '/order/pickup/biru/complete?orderId=1&accessToken=t',
      paymentMethod: 'Jkopay' as const,
    };

    await service.sendOrderPaymentRefund({
      ...notice,
      kind: 'refunding',
      lang: 'zh-TW',
      reason: 'duplicate',
    });
    await service.sendOrderPaymentRefund({
      ...notice,
      kind: 'refunded',
      lang: 'en',
      reason: 'cancelled',
    });

    expect(sent[0].subject).toBe('<b>Biru</b>：訂單 A-001 的一筆付款正在退回');
    expect(sent[0].html).toContain('支付的 $120');
    expect(sent[0].html).toContain('透過街口支付全額退回');
    expect(sent[0].html).toContain('重複付款');
    expect(sent[0].html).toContain('&lt;b&gt;Biru&lt;/b&gt;');
    expect(sent[0].html).toContain('/zh-TW/order/pickup/biru/complete?orderId');
    expect(sent[1].html).toContain('refunded in full through JKO Pay');
    expect(sent[1].html).toContain('already been cancelled');
  });

  it('店員退款通知寫明這次的金額，並依付款方式說明怎麼退回', async () => {
    const notice = {
      amount: '120.00',
      currency: 'TWD',
      email: 'amy@example.com',
      orderNumber: 'A-001',
      organizationName: '<b>Biru</b>',
      path: '/order/pickup/biru/complete?orderId=1&accessToken=t',
    };

    await service.sendOrderRefund({
      ...notice,
      lang: 'zh-TW',
      paymentMethod: 'Credit',
      scope: 'partial',
    });
    await service.sendOrderRefund({
      ...notice,
      lang: 'zh-TW',
      paymentMethod: 'Cash',
      scope: 'full',
    });
    await service.sendOrderRefund({
      ...notice,
      lang: 'en',
      paymentMethod: 'TWQR',
      scope: 'full',
    });

    expect(sent[0].subject).toBe('<b>Biru</b>：訂單 A-001 退款 $120');
    expect(sent[0].html).toContain('這次的退款金額是 $120');
    expect(sent[0].html).toContain('只退部分品項');
    expect(sent[0].html).toContain('您付款的卡片（信用卡）');
    expect(sent[0].html).toContain('&lt;b&gt;Biru&lt;/b&gt;');
    expect(sent[0].html).toContain('/zh-TW/order/pickup/biru/complete?orderId');
    expect(sent[1].html).toContain('已全部退款');
    expect(sent[1].html).toContain('以現金退還');
    expect(sent[2].html).toContain(
      'refunds this amount through TWQR Mobile Payment',
    );
  });

  it('退預購券的通知說明銀行退款要多久，或由門市直接退', async () => {
    const notice = {
      amount: '330.00',
      currency: 'TWD',
      email: 'amy@example.com',
      lang: 'zh-TW' as const,
      orderNumber: 'P-001',
      organizationName: 'Biru',
      path: '/order/pickup/biru/complete?orderId=1',
      paymentMethod: 'Credit' as const,
      scope: 'partial' as const,
    };

    await service.sendOrderRefund({ ...notice, prepaidChannel: 'ecpay' });
    await service.sendOrderRefund({ ...notice, prepaidChannel: 'manual' });

    expect(sent[0].html).toContain('這次申請退的付費券已退回');
    expect(sent[0].html).toContain('同一組還沒使用的贈送券也同時失效');
    expect(sent[0].html).toContain('約 14 到 21 個工作天');
    expect(sent[1].html).toContain('由門市直接退還');
  });

  it('訂單取消通知只在還沒線上付款時說明剛好付款會退回', async () => {
    const notice = {
      email: 'amy@example.com',
      isPrepaidPurchase: false,
      lang: 'zh-TW' as const,
      orderNumber: 'A-001',
      organizationName: '<b>Biru</b>',
      path: '/order/pickup/biru/complete?orderId=1&accessToken=t',
    };

    await service.sendOrderCancelled({
      ...notice,
      awaitingOnlinePayment: true,
    });
    await service.sendOrderCancelled({
      ...notice,
      awaitingOnlinePayment: false,
    });
    await service.sendOrderCancelled({
      ...notice,
      awaitingOnlinePayment: true,
      isPrepaidPurchase: true,
    });

    expect(sent[0].subject).toBe('<b>Biru</b>：訂單 A-001 已取消');
    expect(sent[0].html).toContain('&lt;b&gt;Biru&lt;/b&gt;');
    expect(sent[0].html).toContain('款項會全額退回');
    expect(sent[0].html).toContain('/zh-TW/order/pickup/biru/complete?orderId');
    expect(sent[1].html).not.toContain('款項會全額退回');
    expect(sent[1].html).toContain('請重新下單');
    expect(sent[2].html).toContain('不會發行寄杯與餐券');
    expect(sent[2].html).toContain('款項會全額退回');
    expect(sent[2].html).not.toContain('取餐');
    expect(sent[2].html).not.toContain('請重新下單');
  });

  it('回饋回覆信用收件者的語系，附上跳脫後的回覆與訂單連結；沒有語系時用預設語系', async () => {
    const reply = {
      email: 'amy@example.com',
      orderNumber: 'A-001',
      organizationName: 'Biru',
      path: '/order/pickup/biru/complete?orderId=o1',
      reply: '<b>謝謝</b>',
    };

    await service.sendOrderReviewReply({ ...reply, lang: 'en' });
    await service.sendOrderReviewReply({ ...reply, lang: null });

    expect(sent[0].subject).toBe(
      'Biru replied to your feedback on order A-001',
    );
    expect(sent[0].html).toContain('&lt;b&gt;謝謝&lt;/b&gt;');
    expect(sent[0].html).toContain(
      'href="http://localhost:3000/en/order/pickup/biru/complete?orderId=o1"',
    );
    expect(sent[1].subject).toBe('Biru 回覆了您對訂單 A-001 的回饋');
  });

  it('採購單信附上 PDF，門市名稱與備註都會被跳脫，寄送失敗時往外丟', async () => {
    const pdf = Buffer.from('%PDF-1.4');
    const order = {
      email: 'farm@example.com',
      filename: 'purchase-order-po-1.pdf',
      lang: 'zh-TW' as const,
      note: '<b>週五前</b>',
      organizationName: '<i>Biru</i>',
      pdf,
      supplierName: '牧場',
    };

    await service.sendPurchaseOrder(order);
    await service.sendPurchaseOrder({ ...order, note: null });

    expect(vi.mocked(sendMail).mock.calls.at(-2)?.[0]).toMatchObject({
      to: 'farm@example.com',
      attachments: [
        {
          filename: 'purchase-order-po-1.pdf',
          content: pdf,
          contentType: 'application/pdf',
        },
      ],
    });
    expect(sent[0].subject).toBe('<i>Biru</i> 採購單');
    expect(sent[0].html).toContain('牧場 您好');
    expect(sent[0].html).toContain('備註：&lt;b&gt;週五前&lt;/b&gt;');
    expect(sent[0].html).toContain('&lt;i&gt;Biru&lt;/i&gt; 敬上');
    expect(sent[0].html).not.toContain('<i>Biru</i>');
    expect(sent[1].html).not.toContain('備註');

    vi.mocked(sendMail).mockRejectedValueOnce(smtpError());
    await expect(service.sendPurchaseOrder(order)).rejects.toThrow(
      'Failed to send purchase-order email to f***@example.com',
    );
  });

  it('候位取消信沒有門市說明時不留空白段落', async () => {
    const ticket = {
      email: 'amy@example.com',
      holdUntil: null,
      kind: 'cancelled' as const,
      lang: 'zh-TW' as const,
      organizationName: 'Biru',
      partySize: 2,
      path: '/waitlist/biru/t1',
      ticketNumber: 'A001',
    };

    await service.sendWaitlistNotification({ ...ticket, note: '颱風停業' });
    await service.sendWaitlistNotification(ticket);

    expect(sent[0].subject).toBe('Biru：候位號碼 A001 已取消');
    const paragraphs = (html: string) => html.match(/<p\b[^>]*>/g)?.length;
    expect(sent[0].html).toContain('門市說明：颱風停業');
    expect(sent[1].html).not.toContain('門市說明');
    expect(sent[1].html).not.toMatch(/<p\b[^>]*>\s*<\/p>/);
    expect(paragraphs(sent[1].html)).toBe(paragraphs(sent[0].html)! - 1);
  });

  describe('訂位通知', () => {
    const notice = {
      cancelReason: null,
      email: 'amy@example.com',
      endAt: new Date('2027-01-15T14:00:00+08:00'),
      heldUntil: new Date('2027-01-15T12:10:00+08:00'),
      lang: 'zh-TW' as const,
      organizationName: '<i>Biru</i>',
      partySize: 6,
      path: '/reservations/biru/r1',
      penalty: null,
      startAt: new Date('2027-01-15T12:00:00+08:00'),
      storeNote: null,
      tableNumbers: [1, 2],
    };

    it.each(languagesEnum.enumValues)(
      '%s 的每一種通知都有翻譯，沒有留下未代入的參數',
      async (lang) => {
        const penalty = {
          points: 0.5,
          score: 2,
          suspendedUntil: new Date('2027-02-15T12:00:00+08:00'),
        };
        for (const kind of ['booked', 'rescheduled', 'reminded'] as const)
          for (const partySize of [1, 2])
            await service.sendReservationNotification({
              ...notice,
              kind,
              lang,
              partySize,
            });
        for (const cancelReason of schema.reservationCancelReasonEnum
          .enumValues)
          await service.sendReservationNotification({
            ...notice,
            cancelReason,
            kind: 'cancelled',
            lang,
            storeNote: '颱風停業',
          });
        for (const kind of ['noShow', 'noShowCorrected'] as const)
          for (const suspendedUntil of [null, penalty.suspendedUntil])
            await service.sendReservationNotification({
              ...notice,
              kind,
              lang,
              penalty: { ...penalty, suspendedUntil },
            });

        expect(sent).toHaveLength(13);
        for (const { html, subject } of sent) {
          const text = `${subject}${html.replace(/<style[\s\S]*?<\/style>/g, '')}`;
          expect(text).not.toMatch(/reservation_notification|\{\w+\}/);
          expect(html).not.toContain('<i>Biru</i>');
        }
      },
    );

    it('成立信寫明時間、人數、桌號、保留時間與用餐時間規則', async () => {
      await service.sendReservationNotification({ ...notice, kind: 'booked' });

      const [{ html, subject }] = sent;
      expect(subject).toBe('<i>Biru</i>：訂位成功');
      expect(html).toContain('2027/1/15（週五）');
      expect(html).toMatch(/12:00.{1,3}14:00/);
      expect(html).toContain('6 位');
      expect(html).toContain('1＋2');
      expect(html).toContain('到 12:10。');
      expect(html).toContain('2 人以上團體，客滿時限 2 小時。');
      expect(html).toContain(
        'http://localhost:3000/zh-TW/reservations/biru/r1',
      );
    });

    it('取消與未到的信不寫桌號與入座規則，有記點才寫累計次數', async () => {
      await service.sendReservationNotification({
        ...notice,
        cancelReason: 'customer',
        kind: 'cancelled',
      });
      await service.sendReservationNotification({
        ...notice,
        kind: 'noShow',
        penalty: { points: 1, score: 1, suspendedUntil: null },
      });

      expect(sent[0].html).not.toContain('桌號');
      expect(sent[0].html).not.toContain('累計');
      expect(sent[1].html).not.toContain('遲到');
      expect(sent[1].html).toContain('最近 12 個月累計 1 次');
      expect(sent[1].html).toContain('累計滿 2 次會暫停線上訂位 1 個月');
    });

    it('更正未到的信寫明不計入與更正後的累計，仍在暫停中才寫期限', async () => {
      for (const suspendedUntil of [
        null,
        new Date('2027-02-15T12:00:00+08:00'),
      ])
        await service.sendReservationNotification({
          ...notice,
          kind: 'noShowCorrected',
          penalty: { points: 0, score: 1, suspendedUntil },
        });

      expect(sent[0].subject).toBe('<i>Biru</i>：未到紀錄已更正');
      expect(sent[0].html).toContain(
        '這次已不計入未到，最近 12 個月累計 1 次。',
      );
      expect(sent[0].html).toContain('您可以照常線上訂位。');
      expect(sent[0].html).not.toContain('桌號');
      expect(sent[1].html).not.toContain('您可以照常線上訂位。');
      expect(sent[1].html).toContain('您的線上訂位暫停到 2027年2月15日');
    });
  });
});
