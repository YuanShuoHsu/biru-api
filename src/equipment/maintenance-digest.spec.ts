import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import {
  equipment,
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
  equipmentMaintenanceTaskMenuItem,
} from '../db/schema/equipment.js';
import * as schema from '../db/schema/index.js';
import { member } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';

import { EquipmentNotificationsService } from './equipment-notifications.service.js';

describe('EquipmentNotificationsService.notifyMaintenanceDigest', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const sendMaintenanceDigest = vi.fn();
  let service: EquipmentNotificationsService;
  const now = new Date('2026-12-09T00:30:00Z');

  const task = (
    id: string,
    equipmentId: string,
    intervalDays: number,
    createdAt: string,
  ) =>
    db.insert(equipmentMaintenanceTask).values({
      id,
      equipmentId,
      name: id,
      intervalDays,
      createdAt: new Date(createdAt),
    });

  const sentTo = (email: string) =>
    sendMaintenanceDigest.mock.calls.find(
      ([{ recipient }]) => recipient.email === email,
    )?.[0];

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EquipmentNotificationsService(
      db as unknown as DrizzleDB,
      { sendMaintenanceDigest } as unknown as MailsService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendMaintenanceDigest.mockReset().mockResolvedValue(undefined);
    await client.exec('truncate organization, "user" cascade');
    for (const [id, slug] of [
      ['org', 'biru'],
      ['other', 'other'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $2, $2, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id, slug],
      );
    for (const [id, lang, role, banned] of [
      ['owner', 'en', 'user', false],
      ['admin', 'zh-TW', 'user', false],
      ['staff', 'zh-TW', 'user', false],
      ['bannedAdmin', 'zh-TW', 'user', true],
      ['otherOwner', 'zh-TW', 'user', false],
      ['platformAdmin', 'zh-TW', 'admin', false],
    ] as const)
      await client.query(
        `insert into "user" (id, name, email, first_name, lang, role, banned) values ($1, $1, $1 || '@example.com', $1, $2, $3, $4)`,
        [id, lang, role, banned],
      );
    await db.insert(member).values(
      (
        [
          ['org', 'owner', 'owner', false],
          ['org', 'admin', 'admin', false],
          ['org', 'staff', 'member', false],
          ['org', 'bannedAdmin', 'admin', false],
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
    await db.insert(equipment).values([
      { id: 'espresso', organizationId: 'org', name: '咖啡機' },
      { id: 'grinder', organizationId: 'org', name: '磨豆機' },
      { id: 'otherMachine', organizationId: 'other', name: '別店咖啡機' },
    ]);
  });

  it('把已逾期、今天到期與 7 天內到期的保養項目合成一封，寄給該門市每位成員（含以平台管理員身分加入的），不寄給停權的帳號', async () => {
    await task('descale', 'espresso', 30, '2026-11-01T00:00:00Z');
    await task('rinse', 'espresso', 1, '2026-12-01T00:00:00Z');
    await db.insert(equipmentMaintenanceLog).values({
      id: 'log',
      taskId: 'rinse',
      performedAt: new Date('2026-12-08T03:00:00Z'),
    });
    await task('burrs', 'grinder', 7, '2026-12-02T15:00:00Z');
    await task('filter', 'grinder', 8, '2026-12-01T16:00:00Z');
    await task('gasket', 'espresso', 30, '2026-11-15T15:59:00Z');
    await task('weekly', 'espresso', 7, '2026-12-08T03:00:00Z');

    expect(await service.notifyMaintenanceDigest(now)).toBe(4);
    expect(
      new Set(
        sendMaintenanceDigest.mock.calls.map(
          ([{ recipient }]) => recipient.email,
        ),
      ),
    ).toEqual(
      new Set([
        'admin@example.com',
        'owner@example.com',
        'platformAdmin@example.com',
        'staff@example.com',
      ]),
    );
    expect(sentTo('owner@example.com')).toEqual({
      recipient: expect.objectContaining({
        email: 'owner@example.com',
        lang: 'en',
      }),
      organizationName: 'biru',
      path: '/equipment?organization=biru',
      overdue: [
        {
          equipmentName: '咖啡機',
          name: 'descale',
          dueAt: new Date('2026-12-01T00:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
      ],
      dueToday: [
        {
          equipmentName: '咖啡機',
          name: 'rinse',
          dueAt: new Date('2026-12-09T03:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
        {
          equipmentName: '磨豆機',
          name: 'burrs',
          dueAt: new Date('2026-12-09T15:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
      ],
      dueSoon: [
        {
          equipmentName: '磨豆機',
          name: 'filter',
          dueAt: new Date('2026-12-09T16:00:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
        {
          equipmentName: '咖啡機',
          name: 'gasket',
          dueAt: new Date('2026-12-15T15:59:00Z'),
          intervalServings: null,
          servingsSinceLast: null,
        },
      ],
    });
  });

  it('出餐份數達到使用量週期的項目列在已逾期，排在依日期逾期的項目前面', async () => {
    await client.exec(`
      insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
      insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, ready_at) values
        ('o1', '{"name":"客人"}', 'counter', '1', 'OrderDelivered', 'Cash', 'org', 315, '2026-12-08 01:00:00');
      insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price) values
        ('o1-latte', 'o1', 'latte', '拿鐵', 3, 105);
    `);
    await task('descale', 'espresso', 30, '2026-11-01T00:00:00Z');
    await db.insert(equipmentMaintenanceTask).values([
      {
        id: 'filter',
        equipmentId: 'espresso',
        name: 'filter',
        intervalServings: 3,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        id: 'gasket',
        equipmentId: 'espresso',
        name: 'gasket',
        intervalServings: 4,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ]);
    await db.insert(equipmentMaintenanceTaskMenuItem).values([
      { id: 'filter-latte', taskId: 'filter', menuItemId: 'latte' },
      { id: 'gasket-latte', taskId: 'gasket', menuItemId: 'latte' },
    ]);

    await service.notifyMaintenanceDigest(now);

    expect(sentTo('owner@example.com')).toMatchObject({
      overdue: [
        {
          name: 'filter',
          dueAt: null,
          intervalServings: 3,
          servingsSinceLast: 3,
        },
        { name: 'descale' },
      ],
      dueToday: [],
      dueSoon: [],
    });
  });

  it('每週以內的項目做完後，到期當天才寄', async () => {
    await task('weekly', 'espresso', 7, '2026-12-08T03:00:00Z');

    expect(await service.notifyMaintenanceDigest(now)).toBe(0);
    expect(
      await service.notifyMaintenanceDigest(new Date('2026-12-15T00:00:00Z')),
    ).toBe(4);
    expect(sentTo('owner@example.com')).toMatchObject({
      overdue: [],
      dueToday: [{ name: 'weekly' }],
      dueSoon: [],
    });
  });

  it('沒有已逾期或 7 天內到期的項目時不寄信，第 8 天以後才到期的不列', async () => {
    await task('filter', 'grinder', 30, '2026-11-15T16:00:00Z');
    await task('descale', 'espresso', 30, '2026-11-20T00:00:00Z');

    expect(await service.notifyMaintenanceDigest(now)).toBe(0);
    expect(sendMaintenanceDigest).not.toHaveBeenCalled();
  });

  it('各門市只收到自己的項目，單一收件人寄送失敗時繼續寄給其他人', async () => {
    await task('descale', 'espresso', 30, '2026-11-01T00:00:00Z');
    await task('clean', 'otherMachine', 1, '2026-12-01T00:00:00Z');
    sendMaintenanceDigest.mockRejectedValueOnce(new Error('smtp'));

    expect(await service.notifyMaintenanceDigest(now)).toBe(4);
    expect(sendMaintenanceDigest).toHaveBeenCalledTimes(5);
    expect(sentTo('otherOwner@example.com')).toMatchObject({
      path: '/equipment?organization=other',
      overdue: [{ equipmentName: '別店咖啡機', name: 'clean' }],
      dueToday: [],
      dueSoon: [],
    });
    expect(sentTo('staff@example.com')).toMatchObject({
      overdue: [{ name: 'descale' }],
      dueToday: [],
      dueSoon: [],
    });
  });

  it('已結束營業的門市不寄：成員無法再記錄保養，逾期項目永遠清不掉', async () => {
    await task('descale', 'espresso', 30, '2026-11-01T00:00:00Z');
    await task('clean', 'otherMachine', 1, '2026-12-01T00:00:00Z');
    await client.query(
      `update organization set closed_at = '2026-12-01T00:00:00Z' where id = 'org'`,
    );

    expect(await service.notifyMaintenanceDigest(now)).toBe(1);
    expect(sendMaintenanceDigest).toHaveBeenCalledTimes(1);
    expect(sentTo('otherOwner@example.com')).toMatchObject({
      overdue: [{ name: 'clean' }],
    });
  });
});
