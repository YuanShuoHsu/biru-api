import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { ingredient, ingredientPriceHistory } from '../db/schema/inventory.js';
import { member } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { InventoryNotificationsService } from './inventory-notifications.service.js';

describe('InventoryNotificationsService.notifyPriceChangeDigest', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const sendPriceChangeDigest = vi.fn();
  let service: InventoryNotificationsService;
  const now = new Date('2026-12-09T00:30:00Z');
  let historyIndex = 0;

  const quote = async (
    ingredientId: string,
    createdAt: string,
    price: string,
    eligibleQuantity = '1000',
    eligibleQuantityUnitCode: 'GRM' | 'KGM' = 'GRM',
  ) => {
    historyIndex += 1;
    await db.insert(ingredientPriceHistory).values({
      id: `history${historyIndex}`,
      ingredientId,
      price,
      eligibleQuantity,
      eligibleQuantityUnitCode,
      createdAt: new Date(createdAt),
    });
  };

  const sentTo = (email: string) =>
    sendPriceChangeDigest.mock.calls.find(
      ([{ recipient }]) => recipient.email === email,
    )?.[0];

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new InventoryNotificationsService(
      db as unknown as DrizzleDB,
      { sendPriceChangeDigest } as unknown as MailsService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendPriceChangeDigest.mockReset().mockResolvedValue(undefined);
    await client.exec('truncate ingredient, organization, "user" cascade');
    for (const [id, slug] of [
      ['org', 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, lang, role] of [
      ['owner', 'en', 'user'],
      ['admin', 'zh-TW', 'user'],
      ['staff', 'zh-TW', 'user'],
      ['otherOwner', 'zh-TW', 'user'],
      ['platformAdmin', 'zh-TW', 'admin'],
    ])
      await client.query(
        `insert into "user" (id, name, email, first_name, lang, role) values ($1, $1, $1 || '@example.com', $1, $2, $3)`,
        [id, lang, role],
      );
    await db.insert(member).values(
      (
        [
          ['org', 'owner', 'owner', false],
          ['org', 'admin', 'admin', false],
          ['org', 'staff', 'member', false],
          ['org', 'platformAdmin', 'owner', true],
          ['other', 'otherOwner', 'owner', false],
        ] as const
      ).map(([organizationId, userId, role, joinedAsPlatformAdmin]) => ({
        id: `${organizationId}-${userId}`,
        organizationId,
        userId,
        role,
        joinedAsPlatformAdmin,
        createdAt: now,
      })),
    );
    await db.insert(ingredient).values(
      ['milk', 'beans', 'sugar', 'cream', 'tea'].map((id, sortOrder) => ({
        id,
        name: { en: `${id} (en)`, 'zh-TW': id },
        organizationId: 'org',
        sortOrder,
        unitCode: 'GRM' as const,
      })),
    );
    await db.insert(ingredient).values({
      id: 'otherBeans',
      name: { 'zh-TW': 'otherBeans' },
      organizationId: 'other',
      unitCode: 'GRM',
    });
  });

  it('把前一天單位價格變動 10% 以上的食材合成一封，寄給該門市每位 owner（含以平台管理員身分加入的）', async () => {
    await quote('milk', '2026-12-01T00:00:00Z', '100');
    await quote('milk', '2026-12-08T02:00:00Z', '112');
    await quote('beans', '2026-12-01T00:00:00Z', '500');
    await quote('beans', '2026-12-07T16:00:00Z', '450');

    expect(await service.notifyPriceChangeDigest(now)).toBe(2);
    expect(
      sendPriceChangeDigest.mock.calls.map(
        ([{ recipient }]) => recipient.email,
      ),
    ).toEqual(
      expect.arrayContaining([
        'owner@example.com',
        'platformAdmin@example.com',
      ]),
    );

    const toOwner = sentTo('owner@example.com');
    expect(toOwner).toMatchObject({
      organizationName: 'biru',
      currency: 'TWD',
      path: '/inventory/ingredients?organization=biru',
      threshold: 0.1,
    });
    expect(toOwner.ingredients).toEqual([
      {
        name: 'milk (en)',
        price: '112.00',
        eligibleQuantity: '1000.000',
        eligibleQuantityUnitCode: 'GRM',
        changeRate: 0.12,
      },
      {
        name: 'beans (en)',
        price: '450.00',
        eligibleQuantity: '1000.000',
        eligibleQuantityUnitCode: 'GRM',
        changeRate: -0.1,
      },
    ]);
  });

  it('變動不到 10%、第一次報價、只換包裝而單位價格不變，以及今天的報價都不通知', async () => {
    await quote('milk', '2026-12-01T00:00:00Z', '100');
    await quote('milk', '2026-12-08T02:00:00Z', '109');
    await quote('sugar', '2026-12-08T02:00:00Z', '80');
    await quote('cream', '2026-12-01T00:00:00Z', '100');
    await quote('cream', '2026-12-08T02:00:00Z', '200', '2', 'KGM');
    await quote('tea', '2026-12-01T00:00:00Z', '100');
    await quote('tea', '2026-12-08T16:00:00Z', '300');

    expect(await service.notifyPriceChangeDigest(now)).toBe(0);
    expect(sendPriceChangeDigest).not.toHaveBeenCalled();
  });

  it('同一天改了好幾次時，以當天最後一筆與前一天以前的最後一筆比較', async () => {
    await quote('milk', '2026-12-01T00:00:00Z', '100');
    await quote('milk', '2026-12-08T01:00:00Z', '130');
    await quote('milk', '2026-12-08T03:00:00Z', '102');
    await quote('beans', '2026-12-01T00:00:00Z', '100');
    await quote('beans', '2026-12-05T00:00:00Z', '200');
    await quote('beans', '2026-12-08T01:00:00Z', '100');
    await quote('beans', '2026-12-08T03:00:00Z', '150');

    await service.notifyPriceChangeDigest(now);

    expect(sendPriceChangeDigest).toHaveBeenCalledTimes(2);
    expect(sentTo('owner@example.com').ingredients).toEqual([
      expect.objectContaining({ name: 'beans (en)', changeRate: -0.25 }),
    ]);
  });

  it('各門市只收到自己食材的變動，單一收件人寄送失敗時繼續寄給其他人', async () => {
    await quote('milk', '2026-12-01T00:00:00Z', '100');
    await quote('milk', '2026-12-08T02:00:00Z', '120');
    await quote('otherBeans', '2026-12-01T00:00:00Z', '100');
    await quote('otherBeans', '2026-12-08T02:00:00Z', '150');
    sendPriceChangeDigest.mockRejectedValueOnce(new Error('smtp'));

    expect(await service.notifyPriceChangeDigest(now)).toBe(2);
    expect(sendPriceChangeDigest).toHaveBeenCalledTimes(3);
    expect(sentTo('otherOwner@example.com').ingredients).toEqual([
      expect.objectContaining({ name: 'otherBeans', changeRate: 0.5 }),
    ]);
    expect(sentTo('owner@example.com').ingredients).toEqual([
      expect.objectContaining({ name: 'milk (en)', changeRate: 0.2 }),
    ]);
  });
});
