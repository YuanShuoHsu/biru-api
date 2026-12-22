import { PGlite } from '@electric-sql/pglite';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  inventoryLot,
  inventoryTransaction,
  supplier,
} from '../db/schema/inventory.js';
import { member } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { InventoryNotificationsService } from './inventory-notifications.service.js';

describe('InventoryNotificationsService.notifyLowStockDigest', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const sendLowStockDigest = vi.fn();
  let service: InventoryNotificationsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new InventoryNotificationsService(
      db as unknown as DrizzleDB,
      {
        sendLowStockDigest,
      } as unknown as MailsService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendLowStockDigest.mockReset().mockResolvedValue(undefined);
    await client.exec(
      'truncate ingredient, supplier, organization, "user" cascade',
    );
    for (const [id, slug] of [
      ['org', 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, lang] of [
      ['owner', 'en'],
      ['admin', 'zh-TW'],
      ['staff', 'zh-TW'],
      ['otherOwner', 'zh-TW'],
    ])
      await client.query(
        `insert into "user" (id, name, email, first_name, lang) values ($1, $1, $1 || '@example.com', $1, $2)`,
        [id, lang],
      );
    await db.insert(member).values([
      {
        id: 'm1',
        organizationId: 'org',
        userId: 'owner',
        role: 'owner',
        createdAt: new Date(),
      },
      {
        id: 'm2',
        organizationId: 'org',
        userId: 'admin',
        role: 'admin',
        createdAt: new Date(),
      },
      {
        id: 'm3',
        organizationId: 'org',
        userId: 'staff',
        role: 'member',
        createdAt: new Date(),
      },
      {
        id: 'm4',
        organizationId: 'other',
        userId: 'otherOwner',
        role: 'owner',
        createdAt: new Date(),
      },
    ]);
    await db
      .insert(supplier)
      .values({ id: 'dairy', name: '鮮乳坊', organizationId: 'org' });
    await db.insert(ingredient).values(
      [
        {
          id: 'milk',
          inventoryLevel: '100',
          lowStockThreshold: '500',
          supplierId: 'dairy',
        },
        {
          id: 'oat',
          inventoryLevel: '500',
          lowStockThreshold: '500',
          supplierId: null,
        },
        {
          id: 'beans',
          inventoryLevel: '900',
          lowStockThreshold: '500',
          supplierId: null,
        },
        {
          id: 'cups',
          inventoryLevel: '0',
          lowStockThreshold: null,
          supplierId: null,
        },
      ].map((row, index) => ({
        ...row,
        name: { en: `${row.id} (en)`, 'zh-TW': row.id },
        organizationId: 'org',
        sortOrder: index,
        unitCode: 'MLT' as const,
      })),
    );
    await db.insert(ingredient).values({
      id: 'otherBeans',
      inventoryLevel: '100',
      lowStockThreshold: '500',
      name: { 'zh-TW': 'otherBeans' },
      organizationId: 'other',
      unitCode: 'GRM',
    });
  });

  it('不限量的食材即使低於門檻也不列入摘要', async () => {
    await db
      .update(ingredient)
      .set({ unlimitedStock: true })
      .where(inArray(ingredient.id, ['milk', 'oat', 'otherBeans']));

    await expect(service.notifyLowStockDigest()).resolves.toBe(0);
    expect(sendLowStockDigest).not.toHaveBeenCalled();
  });

  it('已停業的門市不寄，低庫存與到期都一樣', async () => {
    await db.insert(inventoryLot).values({
      id: 'closed-lot',
      expiresOn: '2000-01-01',
      ingredientId: 'otherBeans',
      organizationId: 'other',
      quantity: '100',
      remaining: '100',
    });
    await client.exec(
      `update organization set closed_at = now() where id = 'other'`,
    );

    await expect(service.notifyLowStockDigest()).resolves.toBe(2);
    expect(
      sendLowStockDigest.mock.calls.map(([{ recipient }]) => recipient.email),
    ).not.toContain('otherOwner@example.com');
  });

  it('只寄給有低庫存食材門市的 owner／admin，內容只含該門市跌到門檻以下的食材', async () => {
    const notified = await service.notifyLowStockDigest();

    expect(notified).toBe(3);
    expect(
      sendLowStockDigest.mock.calls.map(([{ recipient }]) => recipient.email),
    ).toEqual(
      expect.arrayContaining(['owner@example.com', 'admin@example.com']),
    );

    const toOwner = sendLowStockDigest.mock.calls.find(
      ([{ recipient }]) => recipient.email === 'owner@example.com',
    )![0];
    expect(toOwner.path).toBe(
      '/inventory/ingredients?organization=biru&lowStock=true',
    );
    expect(toOwner.ingredients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'milk (en)', supplierName: '鮮乳坊' }),
        expect.objectContaining({ name: 'oat (en)', supplierName: null }),
      ]),
    );
    expect(toOwner.ingredients).toHaveLength(2);

    const toOtherOwner = sendLowStockDigest.mock.calls.find(
      ([{ recipient }]) => recipient.email === 'otherOwner@example.com',
    )![0];
    expect(toOtherOwner.ingredients).toEqual([
      expect.objectContaining({ name: 'otherBeans' }),
    ]);
  });

  it('不寄給停權中的帳號，停權已到期的照常寄送', async () => {
    const now = new Date('2026-10-23T00:00:00Z');
    for (const [id, banExpires] of [
      ['bannedAdmin', null],
      ['banLiftedAdmin', '2026-10-22T00:00:00Z'],
      ['stillBannedAdmin', '2026-10-24T00:00:00Z'],
    ])
      await client.query(
        `insert into "user" (id, name, email, first_name, banned, ban_expires) values ($1, $1, $1 || '@example.com', $1, true, $2)`,
        [id, banExpires],
      );
    await db.insert(member).values(
      ['bannedAdmin', 'banLiftedAdmin', 'stillBannedAdmin'].map((userId) => ({
        id: userId,
        organizationId: 'org',
        userId,
        role: 'admin' as const,
        createdAt: now,
      })),
    );

    await service.notifyLowStockDigest(now);

    const emails = sendLowStockDigest.mock.calls.map(
      ([{ recipient }]) => recipient.email,
    );
    expect(emails).toContain('banLiftedAdmin@example.com');
    expect(emails).not.toContain('bannedAdmin@example.com');
    expect(emails).not.toContain('stillBannedAdmin@example.com');
  });

  it('以平台管理員身分加入的 owner 不寄，改由全平台總覽信涵蓋', async () => {
    await client.query(
      `insert into "user" (id, name, email, first_name, role) values ('platformAdmin', 'platformAdmin', 'platformAdmin@example.com', 'platformAdmin', 'admin')`,
    );
    await db.insert(member).values({
      id: 'm5',
      organizationId: 'org',
      userId: 'platformAdmin',
      role: 'owner',
      joinedAsPlatformAdmin: true,
      createdAt: new Date(),
    });

    await service.notifyLowStockDigest();

    const emails = sendLowStockDigest.mock.calls.map(
      ([{ recipient }]) => recipient.email,
    );
    expect(emails).toContain('owner@example.com');
    expect(emails).not.toContain('platformAdmin@example.com');
  });

  it('沒有低庫存食材時不寄信', async () => {
    await client.exec(`update ingredient set inventory_level = 1000`);

    expect(await service.notifyLowStockDigest()).toBe(0);
    expect(sendLowStockDigest).not.toHaveBeenCalled();
  });

  describe('今天到期與已過期的食材', () => {
    const now = new Date('2026-12-05T00:00:00Z');

    beforeEach(async () => {
      await client.exec(`update ingredient set inventory_level = 1000`);
      await db.insert(inventoryLot).values(
        [
          ['milk', '2026-12-05', '300'],
          ['milk', '2026-12-05', '200'],
          ['oat', '2026-12-05', '0'],
          ['beans', '2026-12-06', '100'],
          ['beans', '2026-12-04', '40'],
          ['cups', '2026-12-05', '10'],
        ].map(([ingredientId, expiresOn, remaining], index) => ({
          id: `lot${index}`,
          expiresOn,
          ingredientId,
          organizationId: 'org',
          quantity: '500',
          remaining,
        })),
      );
      await db
        .update(ingredient)
        .set({ unlimitedStock: true })
        .where(inArray(ingredient.id, ['cups']));
    });

    it('門市沒有低庫存食材時，仍把今天到期與尚未報廢的過期批次寄給該門市', async () => {
      expect(await service.notifyLowStockDigest(now)).toBe(2);

      const toOwner = sendLowStockDigest.mock.calls.find(
        ([{ recipient }]) => recipient.email === 'owner@example.com',
      )![0];
      expect(toOwner.path).toBe('/inventory/ingredients?organization=biru');
      expect(toOwner.ingredients).toEqual([]);
      expect(toOwner.expiringToday).toEqual([
        { name: 'milk (en)', quantity: 500, unitCode: 'MLT' },
      ]);
      expect(toOwner.expired).toEqual([
        { name: 'beans (en)', quantity: 40, unitCode: 'MLT' },
      ]);
      expect(
        sendLowStockDigest.mock.calls.map(([{ recipient }]) => recipient.email),
      ).not.toContain('otherOwner@example.com');
    });

    it('已過期列出過去 24 小時自動記為到期報廢的量，人工記錄或更早的報廢不列入', async () => {
      await db.delete(inventoryLot);
      await db.insert(inventoryTransaction).values(
        (
          [
            ['milk', '-120', null, '2026-12-04T16:00:00Z'],
            ['milk', '-30', null, '2026-12-04T16:00:01Z'],
            ['oat', '-50', 'owner', '2026-12-04T16:00:00Z'],
            ['beans', '-70', null, '2026-12-03T16:00:00Z'],
            ['cups', '-5', null, '2026-12-04T16:00:00Z'],
          ] as const
        ).map(([ingredientId, quantity, createdBy, createdAt], index) => ({
          id: `waste${index}`,
          createdAt: new Date(createdAt),
          createdBy,
          ingredientId,
          organizationId: 'org',
          quantity,
          wasteReason: 'expired' as const,
        })),
      );

      expect(await service.notifyLowStockDigest(now)).toBe(2);

      const toOwner = sendLowStockDigest.mock.calls[0][0];
      expect(toOwner.expiringToday).toEqual([]);
      expect(toOwner.expired).toEqual([
        { name: expect.any(String), quantity: 150, unitCode: 'MLT' },
      ]);
    });

    it('同時有低庫存食材時連結維持低庫存篩選', async () => {
      await client.exec(
        `update ingredient set inventory_level = 100 where id = 'oat'`,
      );

      await service.notifyLowStockDigest(now);

      const toOwner = sendLowStockDigest.mock.calls.find(
        ([{ recipient }]) => recipient.email === 'owner@example.com',
      )![0];
      expect(toOwner.path).toBe(
        '/inventory/ingredients?organization=biru&lowStock=true',
      );
      expect(toOwner.ingredients).toEqual([
        expect.objectContaining({ name: 'oat (en)' }),
      ]);
      expect(toOwner.expiringToday).toHaveLength(1);
    });
  });

  it('單一收件人寄送失敗時繼續寄給其他人', async () => {
    sendLowStockDigest.mockRejectedValueOnce(new Error('smtp'));

    expect(await service.notifyLowStockDigest()).toBe(2);
    expect(sendLowStockDigest).toHaveBeenCalledTimes(3);
  });
});
