import type { ConfigService } from '@nestjs/config';

import type { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { SaveEmailCampaignDto } from './dto/email-campaign.dto.js';
import { EmailCampaignSenderService } from './email-campaign-sender.service.js';
import { EmailCampaignsService } from './email-campaigns.service.js';

const draft: SaveEmailCampaignDto = {
  actionLabel: null,
  actionPath: null,
  body: { 'zh-TW': '大園店開幕了' },
  subject: { 'zh-TW': '開幕通知' },
};

describe('會員通知信（PGlite）', () => {
  let client: PGlite;
  let campaigns: EmailCampaignsService;
  let sender: EmailCampaignSenderService;
  let dailyLimit: string;

  const sendEmailCampaign = vi.fn<MailsService['sendEmailCampaign']>();
  const sendEmailCampaignTest = vi.fn<MailsService['sendEmailCampaignTest']>();
  const mailed = () =>
    sendEmailCampaign.mock.calls.map(([userId]) => userId).toSorted();
  const createSent = async () => {
    const { id } = await campaigns.create(draft, 'admin');
    await campaigns.send(id);
    return id;
  };

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const config = { get: () => dailyLimit } as unknown as ConfigService;
    const mails = {
      sendEmailCampaign,
      sendEmailCampaignTest,
    } as unknown as MailsService;
    campaigns = new EmailCampaignsService(db, config, mails);
    sender = new EmailCampaignSenderService(db, config, mails);
    Object.assign(sender, { logger: { error: vi.fn() } });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2027-01-10T02:00Z'), toFake: ['Date'] });
    dailyLimit = '50';
    sendEmailCampaign.mockReset().mockResolvedValue(true);
    sendEmailCampaignTest.mockReset().mockResolvedValue();
    await client.exec(`
      truncate email_campaign, "user", deleted_record cascade;
      insert into "user" (id, name, first_name, email, email_verified, email_subscribed, banned) values
        ('admin', '店主', '店主', 'admin@example.com', true, false, false),
        ('a', 'a', 'a', 'a@example.com', true, true, false),
        ('b', 'b', 'b', 'b@example.com', true, true, false),
        ('c', 'c', 'c', 'c@example.com', true, true, false),
        ('unverified', 'u', 'u', 'u@example.com', false, true, false),
        ('banned', 'x', 'x', 'x@example.com', true, true, true);
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('只寄給訂閱、已驗證且沒停權的會員，每人一封，寄完就結束', async () => {
    expect(await campaigns.audience()).toEqual({
      dailyLimit: 50,
      estimatedDays: 1,
      recipients: 3,
    });
    const id = await createSent();

    expect(await sender.sendDue()).toBe(3);
    expect(await sender.sendDue()).toBe(0);

    expect(mailed()).toEqual(['a', 'b', 'c']);
    expect(await campaigns.findOne(id)).toMatchObject({
      createdByEmail: 'admin@example.com',
      deliveries: { failed: 0, sent: 3, skipped: 0, total: 3 },
      status: 'completed',
    });
  });

  it('到了每日上限就停，隔天（UTC）接著寄剩下的', async () => {
    dailyLimit = '2';
    const id = await createSent();

    await sender.sendDue();
    await sender.sendDue();
    expect(sendEmailCampaign).toHaveBeenCalledTimes(2);
    expect(await campaigns.findOne(id)).toMatchObject({ status: 'sending' });

    vi.setSystemTime(new Date('2027-01-11T00:00Z'));
    await sender.sendDue();
    expect(mailed()).toEqual(['a', 'b', 'c']);
    expect(await campaigns.findOne(id)).toMatchObject({ status: 'completed' });
  });

  it('每日上限由所有通知信共用', async () => {
    dailyLimit = '4';
    await createSent();
    await createSent();

    expect(await sender.sendDue()).toBe(4);
  });

  it('排程時間到才寄，取消排程退回草稿', async () => {
    const { id } = await campaigns.create(draft, 'admin');
    await campaigns.send(id, '2027-01-10T03:00:00Z');
    await expect(campaigns.update(id, draft)).rejects.toMatchObject({
      response: { code: 'notDraft' },
    });
    expect(await sender.sendDue()).toBe(0);

    expect(await campaigns.cancel(id)).toMatchObject({
      scheduledAt: null,
      status: 'draft',
    });
    vi.setSystemTime(new Date('2027-01-10T04:00Z'));
    expect(await sender.sendDue()).toBe(0);
    await expect(
      campaigns.send(id, '2027-01-10T03:00:00Z'),
    ).rejects.toMatchObject({ response: { code: 'scheduledInPast' } });
  });

  it('寄到一半取消後不再寄，也不能再刪除', async () => {
    dailyLimit = '1';
    const id = await createSent();
    await sender.sendDue();

    expect(await campaigns.cancel(id)).toMatchObject({
      deliveries: { sent: 1, total: 3 },
      status: 'cancelled',
    });
    dailyLimit = '50';
    expect(await sender.sendDue()).toBe(0);
    await expect(campaigns.cancel(id)).rejects.toMatchObject({
      response: { code: 'notCancellable' },
    });
    await expect(campaigns.remove(id)).rejects.toMatchObject({
      response: { code: 'notDraft' },
    });
  });

  it('寄信失敗就停下這一輪，1 小時後重試，5 次都失敗才放棄', async () => {
    await client.exec(`delete from "user" where id in ('b', 'c')`);
    sendEmailCampaign.mockRejectedValue(new Error('quota exceeded'));
    const id = await createSent();

    for (let attempt = 1; attempt <= 5; attempt++) {
      await sender.sendDue();
      await sender.sendDue();
      expect(sendEmailCampaign).toHaveBeenCalledTimes(attempt);
      vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    }
    await sender.sendDue();

    expect(sendEmailCampaign).toHaveBeenCalledTimes(5);
    expect(await campaigns.findOne(id)).toMatchObject({
      deliveries: { failed: 1, sent: 0 },
      status: 'completed',
    });
  });

  it('寄信途中行程中斷的不重寄，其餘接著寄', async () => {
    dailyLimit = '1';
    const id = await createSent();
    await sender.sendDue();
    await client.exec(
      `update email_campaign_delivery set status = 'sending' where status = 'sent'`,
    );
    dailyLimit = '50';
    vi.setSystemTime(new Date('2027-01-10T02:11Z'));

    expect(await sender.sendDue()).toBe(2);
    expect(mailed()).toEqual(['a', 'b', 'c']);
    expect(await campaigns.findOne(id)).toMatchObject({
      deliveries: { failed: 1, sent: 2 },
      status: 'completed',
    });
  });

  it('輪到時已取消訂閱或刪除帳號的略過', async () => {
    dailyLimit = '0';
    const id = await createSent();
    await sender.sendDue();
    expect(await campaigns.audience()).toMatchObject({ estimatedDays: null });
    await client.exec(`delete from "user" where id = 'a'`);
    sendEmailCampaign.mockImplementation((userId) =>
      Promise.resolve(userId !== 'b'),
    );
    dailyLimit = '50';

    expect(await sender.sendDue()).toBe(1);
    expect(await campaigns.findOne(id)).toMatchObject({
      deliveries: { sent: 1, skipped: 2, total: 3 },
      status: 'completed',
    });
  });

  it('測試信只寄給自己', async () => {
    const { id } = await campaigns.create(draft, 'admin');
    const self = { email: 'admin@example.com', id: 'admin' };

    await campaigns.sendTest(id, self, 'ja');

    expect(sendEmailCampaignTest).toHaveBeenCalledWith(
      self,
      expect.objectContaining({ id }),
      'ja',
    );
    expect(sendEmailCampaign).not.toHaveBeenCalled();
  });

  it.each([
    ['contentIncomplete', { subject: { en: 'Open' }, body: { en: 'Hi' } }],
    ['contentIncomplete', { subject: { ...draft.subject, en: 'Open' } }],
    ['actionIncomplete', { actionPath: '/order/pickup/biru' }],
    [
      'contentIncomplete',
      { actionLabel: { en: 'Order' }, actionPath: '/order/pickup/biru' },
    ],
  ])('內容不完整回 %s', async (code, change) => {
    await expect(
      campaigns.create({ ...draft, ...change }, 'admin'),
    ).rejects.toMatchObject({ response: { code } });
  });

  it.each([
    ['/', true],
    ['/order/pickup/biru?a=1#menu', true],
    ['/energy', true],
    ['//evil.example', false],
    ['/\\evil.example', false],
    ['https://evil.example', false],
    ['/zh-TW/order', false],
    ['/en', false],
  ])('按鈕連結 %s：%s', async (actionPath, valid) => {
    const errors = await validate(
      plainToInstance(SaveEmailCampaignDto, {
        ...draft,
        actionLabel: { 'zh-TW': '看菜單' },
        actionPath,
      }),
    );

    expect(errors.length === 0).toBe(valid);
  });
});
