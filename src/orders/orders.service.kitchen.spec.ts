import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { ADMIN_BOARD_COLUMN_LIMIT } from '../common/constants/board.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { OrdersService } from './orders.service.js';

describe('OrdersService kitchen lists', () => {
  let client: PGlite;
  let service: OrdersService;

  const addOrder = (
    id: string,
    {
      createdAt = '2026-11-12 01:00:00',
      orderStatus = 'OrderProcessing',
      paymentDate = '2026-11-12 01:00:00',
      pickupTime = null,
      readyAt = null,
      sellerId = 'org',
    }: {
      createdAt?: string;
      orderStatus?: string;
      paymentDate?: string | null;
      pickupTime?: string | null;
      readyAt?: string | null;
      sellerId?: string;
    } = {},
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, payment_date, pickup_time, ready_at, seller_id, subtotal, created_at)
       values ($1, '{"name":"客人"}', 'pickup', '1', $2, 'Cash', $3, $4, $5, $6, 100, $7)`,
      [id, orderStatus, paymentDate, pickupTime, readyAt, sellerId, createdAt],
    );

  const idsOf = async (slug: string, printerId?: string) =>
    (await service.listKitchenOrders(slug, { printerId })).map(({ id }) => id);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('busy', 'Busy', 'busy', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into kitchen_station (id, organization_id, name) values
         ('bar-station', 'org', '吧台'),
         ('kitchen-station', 'org', '廚房'),
         ('empty-station', 'org', '外場'),
         ('elsewhere-station', 'other', '吧台');
       insert into printer (id, organization_id, purpose, name, username, digest_ha1, kitchen_station_id) values
         ('bar', 'org', 'orderTicket', '吧台', 'bar', 'ha1', 'bar-station'),
         ('kitchen', 'org', 'orderTicket', '廚房', 'kitchen', 'ha1', 'kitchen-station'),
         ('kitchen-2', 'org', 'orderTicket', '廚房二', 'kitchen-2', 'ha1', 'kitchen-station'),
         ('elsewhere-bar', 'other', 'orderTicket', '吧台', 'elsewhere-bar', 'ha1', 'elsewhere-station');`,
    );

    await addOrder('paid-late', { paymentDate: '2026-11-12 03:00:00' });
    await addOrder('paid-early', { paymentDate: '2026-11-12 02:00:00' });
    await addOrder('scheduled', {
      paymentDate: '2026-11-12 00:30:00',
      pickupTime: '2026-11-12 02:30:00',
    });
    await addOrder('tie-b', { paymentDate: '2026-11-12 04:00:00' });
    await addOrder('tie-a', { paymentDate: '2026-11-12 04:00:00' });
    await addOrder('due', {
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
    });
    await addOrder('ready', { orderStatus: 'OrderPickupAvailable' });
    await addOrder('ready-old', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:48:00',
    });
    await addOrder('ready-new', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:55:00',
    });
    await addOrder('ready-tie-b', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:50:00',
    });
    await addOrder('ready-tie-a', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:50:00',
    });
    await addOrder('ready-edge', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:45:00',
    });
    await addOrder('ready-expired', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:44:59',
    });
    await addOrder('ready-elsewhere', {
      orderStatus: 'OrderPickupAvailable',
      readyAt: '2026-11-12 04:55:00',
      sellerId: 'other',
    });
    await addOrder('delivered', {
      orderStatus: 'OrderDelivered',
      readyAt: '2026-11-12 04:55:00',
    });
    await addOrder('other-store', { sellerId: 'other' });
    await addOrder('stale', {
      createdAt: '2026-11-11 00:59:59',
      paymentDate: '2026-11-11 00:59:59',
    });
    await addOrder('scheduled-stale', {
      createdAt: '2026-11-12 01:00:00',
      pickupTime: '2026-11-11 00:59:59',
    });
    await addOrder('cup-only', { paymentDate: '2026-11-12 03:30:00' });
    await addOrder('window-edge', {
      createdAt: '2026-11-11 05:00:00',
      paymentDate: '2026-11-12 04:30:00',
    });

    await client.exec(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, prepared_at) values
         ('latte', 'paid-early', 'm1', '拿鐵', 1, 100, now()),
         ('cake', 'paid-early', 'm2', '蛋糕', 2, 100, null),
         ('tea', 'paid-late', 'm3', '紅茶', 1, 100, null),
         ('soda', 'scheduled', 'm4', '汽水', 1, 100, null),
         ('elsewhere', 'other-store', 'm1', '拿鐵', 1, 100, null),
         ('ready-latte', 'ready-new', 'm1', '拿鐵', 1, 100, now()),
         ('ready-cake', 'ready-new', 'm2', '蛋糕', 1, 100, now()),
         ('old-tea', 'ready-old', 'm3', '紅茶', 1, 100, now());
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, modifiers, cup_received_at) values
         ('own-cup-waiting', 'paid-late', 'm5', '美式', 1, 95, '[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]', null),
         ('own-cup-received', 'paid-late', 'm5', '美式', 1, 95, '[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]', now()),
         ('add-on-cup-waiting', 'cup-only', 'm6', '蛋糕', 1, 100, null, null),
         ('ready-own-cup', 'ready-old', 'm5', '美式', 1, 95, '[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]', null);
       update order_item set add_ons = '[{"menuItemId":"m5","menuItemName":"美式","unitPrice":"95","modifiers":[{"modifierGroupId":"g","modifierGroupName":"封口","modifierId":"own","modifierName":"自備杯","priceAdjustment":"-5.00","customerProvidedCup":true}]}]' where id = 'add-on-cup-waiting';
       insert into order_ticket_job (id, order_id, printer_id, organization_id, kind, order_item_ids, copy, status) values
         ('early-bar', 'paid-early', 'bar', 'org', 'order', '{latte}', 'original', 'printed'),
         ('early-kitchen', 'paid-early', 'kitchen', 'org', 'order', '{cake}', 'original', 'queued'),
         ('late-kitchen', 'paid-late', 'kitchen', 'org', 'order', '{tea}', 'original', 'queued'),
         ('late-kitchen-2', 'paid-late', 'kitchen-2', 'org', 'order', '{own-cup-received}', 'original', 'queued'),
         ('scheduled-bar-cancelled', 'scheduled', 'bar', 'org', 'order', '{soda}', 'original', 'cancelled'),
         ('scheduled-bar-reprint', 'scheduled', 'bar', 'org', 'order', '{soda}', 'reprint', 'printed'),
         ('other-bar', 'other-store', 'elsewhere-bar', 'other', 'order', '{elsewhere}', 'original', 'printed'),
         ('ready-new-bar', 'ready-new', 'bar', 'org', 'order', '{ready-latte}', 'original', 'printed'),
         ('ready-new-kitchen', 'ready-new', 'kitchen', 'org', 'order', '{ready-cake}', 'original', 'printed'),
         ('ready-old-kitchen', 'ready-old', 'kitchen', 'org', 'order', '{old-tea}', 'original', 'printed');
       insert into refund (id, order_id, amount, scope, channel, items, status) values
         ('cake-refund', 'paid-early', 100, 'partial', 'manual', '[{"orderItemId":"cake","quantity":1,"amount":"100","menuItemName":"蛋糕","unitPrice":"100"}]', 'refunded'),
         ('ready-cake-refund', 'ready-new', 100, 'partial', 'manual', '[{"orderItemId":"ready-cake","quantity":1,"amount":"100","menuItemName":"蛋糕","unitPrice":"100"}]', 'refunded');`,
    );

    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, payment_date, seller_id, subtotal, created_at)
       select 'busy-' || n, '{"name":"客人"}', 'pickup', '1', 'OrderProcessing', 'Cash', '2026-11-12 01:00:00'::timestamp + n * interval '1 second', 'busy', 100, now()
       from generate_series(0, $1) n`,
      [ADMIN_BOARD_COLUMN_LIMIT],
    );
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-11-12T05:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await client.close();
  });

  it('只列本店看板時間範圍內製作中的訂單，依預約取餐或付款時間排序，同時間依 id', async () => {
    await expect(idsOf('biru')).resolves.toEqual([
      'paid-early',
      'scheduled',
      'paid-late',
      'tie-a',
      'tie-b',
      'window-edge',
    ]);
  });

  it('帶出品項做好的標記、已退款數量與工作單印表機', async () => {
    const [paidEarly] = await service.listKitchenOrders('biru', {});

    expect(paidEarly.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'latte',
          preparedAt: expect.any(Date),
          refundedQuantity: 0,
        }),
        expect.objectContaining({ id: 'cake', refundedQuantity: 1 }),
      ]),
    );
    expect(paidEarly.items).toHaveLength(2);
    expect(paidEarly.orderTicketPrinterIds).toEqual(['bar', 'kitchen']);
  });

  it('指定印表機時只列那台未取消正本工作單負責的品項，沒有品項的訂單不列', async () => {
    const itemIdsOf = async (printerId: string) =>
      (await service.listKitchenOrders('biru', { printerId })).map(
        ({ id, items }) => [id, items.map((item) => item.id)],
      );

    await expect(itemIdsOf('bar')).resolves.toEqual([
      ['paid-early', ['latte']],
    ]);
    await expect(itemIdsOf('kitchen')).resolves.toEqual([
      ['paid-early', ['cake']],
      ['paid-late', ['tea']],
    ]);
  });

  it('指定工作站時列出掛在它上面的每台印表機負責的品項，與印表機並用時只看該台', async () => {
    const itemIdsOf = async (query: {
      printerId?: string;
      stationId: string;
    }) =>
      (await service.listKitchenOrders('biru', query)).map(({ id, items }) => [
        id,
        items.map((item) => item.id).sort(),
      ]);

    await expect(itemIdsOf({ stationId: 'bar-station' })).resolves.toEqual([
      ['paid-early', ['latte']],
    ]);
    await expect(itemIdsOf({ stationId: 'kitchen-station' })).resolves.toEqual([
      ['paid-early', ['cake']],
      ['paid-late', ['own-cup-received', 'tea']],
    ]);
    await expect(
      itemIdsOf({ printerId: 'kitchen-2', stationId: 'kitchen-station' }),
    ).resolves.toEqual([['paid-late', ['own-cup-received']]]);
    await expect(
      itemIdsOf({ printerId: 'bar', stationId: 'kitchen-station' }),
    ).resolves.toEqual([]);
    await expect(itemIdsOf({ stationId: 'empty-station' })).resolves.toEqual(
      [],
    );
  });

  it('別家店的工作站查不到任何訂單', async () => {
    await expect(
      service.listKitchenOrders('biru', { stationId: 'elsewhere-station' }),
    ).resolves.toEqual([]);
  });

  it('還沒收杯的自備杯品項不列，品項全在等杯的訂單也不列', async () => {
    const orders = await service.listKitchenOrders('biru', {});

    expect(orders.map(({ id }) => id)).not.toContain('cup-only');
    expect(
      orders.find(({ id }) => id === 'paid-late')?.items.map(({ id }) => id),
    ).toEqual(expect.arrayContaining(['tea', 'own-cup-received']));
    expect(orders.find(({ id }) => id === 'paid-late')?.items).toHaveLength(2);
  });

  it('別家店的印表機查不到任何訂單', async () => {
    await expect(idsOf('biru', 'elsewhere-bar')).resolves.toEqual([]);
  });

  it('最多回 ADMIN_BOARD_COLUMN_LIMIT 筆，取最早的', async () => {
    const ids = await idsOf('busy');

    expect(ids).toHaveLength(ADMIN_BOARD_COLUMN_LIMIT);
    expect(ids[0]).toBe('busy-0');
    expect(ids).not.toContain(`busy-${ADMIN_BOARD_COLUMN_LIMIT}`);
  });

  describe('listRecentKitchenOrders', () => {
    const recentOf = async (slug: string, printerId?: string) =>
      (await service.listRecentKitchenOrders(slug, { printerId })).map(
        ({ id, items }) => [id, items.map((item) => item.id)],
      );

    it('只列本店 15 分鐘內轉為可取餐的訂單，依轉為可取餐的時間由新到舊，同時間依 id', async () => {
      expect((await recentOf('biru')).map(([id]) => id)).toEqual([
        'ready-new',
        'ready-tie-a',
        'ready-tie-b',
        'ready-old',
        'ready-edge',
      ]);
    });

    it('帶出已退款數量，已可取餐的訂單仍列出還沒收杯的自備杯品項', async () => {
      const orders = await service.listRecentKitchenOrders('biru', {});

      expect(orders.find(({ id }) => id === 'ready-new')?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'ready-latte', refundedQuantity: 0 }),
          expect.objectContaining({ id: 'ready-cake', refundedQuantity: 1 }),
        ]),
      );
      expect(
        orders.find(({ id }) => id === 'ready-old')?.items.map(({ id }) => id),
      ).toEqual(expect.arrayContaining(['old-tea', 'ready-own-cup']));
    });

    it('指定印表機時只列那台正本工作單負責的品項，沒有品項的訂單不列', async () => {
      await expect(recentOf('biru', 'bar')).resolves.toEqual([
        ['ready-new', ['ready-latte']],
      ]);
      await expect(recentOf('biru', 'kitchen')).resolves.toEqual([
        ['ready-new', ['ready-cake']],
        ['ready-old', ['old-tea']],
      ]);
    });

    it('指定工作站時列出掛在它上面的印表機負責的品項，空工作站與別家店的工作站查不到', async () => {
      const recentOfStation = async (stationId: string) =>
        (await service.listRecentKitchenOrders('biru', { stationId })).map(
          ({ id, items }) => [id, items.map((item) => item.id)],
        );

      await expect(recentOfStation('bar-station')).resolves.toEqual([
        ['ready-new', ['ready-latte']],
      ]);
      await expect(recentOfStation('kitchen-station')).resolves.toEqual([
        ['ready-new', ['ready-cake']],
        ['ready-old', ['old-tea']],
      ]);
      await expect(recentOfStation('empty-station')).resolves.toEqual([]);
      await expect(recentOfStation('elsewhere-station')).resolves.toEqual([]);
    });
  });
});
