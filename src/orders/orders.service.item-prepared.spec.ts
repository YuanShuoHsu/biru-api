import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ORDER_STATUS_UPDATED_EVENT } from '../events/order-status-updated.event.js';
import { ORDER_UPDATED_EVENT } from '../events/order-updated.event.js';

import { OrdersService } from './orders.service.js';

describe('OrdersService.setOrderItemPrepared', () => {
  let client: PGlite;
  let emit: ReturnType<typeof vi.spyOn>;
  let service: OrdersService;

  const preparedAtOf = async (orderItemId: string) =>
    (
      await client.query<{ prepared_at: Date | null }>(
        'select prepared_at from order_item where id = $1',
        [orderItemId],
      )
    ).rows[0].prepared_at;

  const statusOf = async (orderId: string) =>
    (
      await client.query<{ order_status: string; ready_at: Date | null }>(
        'select order_status, ready_at from "order" where id = $1',
        [orderId],
      )
    ).rows[0];

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const eventEmitter = new EventEmitter2();
    emit = vi.spyOn(eventEmitter, 'emit');
    service = new OrdersService(
      db as unknown as DrizzleDB,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { withdrawOrder: vi.fn() } as never,
      eventEmitter,
      {} as never,
      {} as never,
      { withdrawUnusedEarn: vi.fn() } as never,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, confirmation_number, seller_id, subtotal, created_at) values
         ('processing', '{"name":"客人"}', 'counter', '1', 'OrderProcessing', 'Cash', 'c1', 'org', 100, now()),
         ('ready', '{"name":"客人"}', 'counter', '2', 'OrderPickupAvailable', 'Cash', 'c2', 'org', 100, now()),
         ('elsewhere', '{"name":"客人"}', 'counter', '3', 'OrderProcessing', 'Cash', 'c3', 'other', 100, now()),
         ('reverting', '{"name":"客人"}', 'counter', '4', 'OrderProcessing', 'Cash', 'c4', 'org', 100, now()),
         ('refunded', '{"name":"客人"}', 'counter', '5', 'OrderProcessing', 'Credit', 'c5', 'org', 200, now()),
         ('auto', '{"name":"客人"}', 'counter', '6', 'OrderProcessing', 'Cash', 'c6', 'org', 200, now()),
         ('recall', '{"name":"客人"}', 'counter', '7', 'OrderPickupAvailable', 'Cash', 'c7', 'org', 200, now()),
         ('partly-refunded', '{"name":"客人"}', 'counter', '8', 'OrderProcessing', 'Cash', 'c8', 'org', 200, now());
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price) values
         ('latte', 'processing', 'm1', '拿鐵', 1, 100),
         ('mocha', 'processing', 'm2', '摩卡', 1, 100),
         ('served', 'ready', 'm1', '拿鐵', 1, 100),
         ('foreign', 'elsewhere', 'm1', '拿鐵', 1, 100),
         ('reverted-latte', 'reverting', 'm1', '拿鐵', 1, 100),
         ('reverted-mocha', 'reverting', 'm2', '摩卡', 1, 100),
         ('all-refunded', 'refunded', 'm1', '拿鐵', 2, 100),
         ('half-refunded', 'refunded', 'm2', '摩卡', 2, 100),
         ('auto-latte', 'auto', 'm1', '拿鐵', 1, 100),
         ('auto-mocha', 'auto', 'm2', '摩卡', 1, 100),
         ('gone-latte', 'partly-refunded', 'm1', '拿鐵', 1, 100),
         ('kept-mocha', 'partly-refunded', 'm2', '摩卡', 1, 100);
       insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, prepared_at) values
         ('recall-latte', 'recall', 'm1', '拿鐵', 1, 100, now()),
         ('recall-mocha', 'recall', 'm2', '摩卡', 1, 100, null);
       update "order" set ready_at = now() where id = 'recall';
       insert into refund (id, order_id, amount, scope, channel, items, status) values
         ('first', 'refunded', 200, 'partial', 'manual', '[{"orderItemId":"all-refunded","quantity":1,"amount":"100","menuItemName":"拿鐵","unitPrice":"100"},{"orderItemId":"half-refunded","quantity":1,"amount":"100","menuItemName":"摩卡","unitPrice":"100"}]', 'refunded'),
         ('second', 'refunded', 100, 'partial', 'manual', '[{"orderItemId":"all-refunded","quantity":1,"amount":"100","menuItemName":"拿鐵","unitPrice":"100"}]', 'pending'),
         ('third', 'partly-refunded', 100, 'partial', 'manual', '[{"orderItemId":"gone-latte","quantity":1,"amount":"100","menuItemName":"拿鐵","unitPrice":"100"}]', 'refunded');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    emit.mockClear();
  });

  it('標記完成後記下時間，重複標記保留第一次的時間，取消後清空', async () => {
    const marked = await service.setOrderItemPrepared(
      'biru',
      'processing',
      'latte',
      true,
    );
    expect(marked).toMatchObject({ id: 'latte', preparedAt: expect.any(Date) });
    const first = await preparedAtOf('latte');
    expect(first).toBeInstanceOf(Date);

    await service.setOrderItemPrepared('biru', 'processing', 'latte', true);
    expect(await preparedAtOf('latte')).toEqual(first);
    expect(await preparedAtOf('mocha')).toBeNull();

    await expect(
      service.setOrderItemPrepared('biru', 'processing', 'latte', false),
    ).resolves.toMatchObject({ id: 'latte', preparedAt: null });
    expect(await preparedAtOf('latte')).toBeNull();
  });

  it('每次變更都通知店員看板', async () => {
    await service.setOrderItemPrepared('biru', 'processing', 'mocha', true);

    expect(emit).toHaveBeenCalledWith(ORDER_UPDATED_EVENT, {
      orderId: 'processing',
      organizationId: 'org',
    });
  });

  it('訂單不在製作中時拒絕', async () => {
    await expect(
      service.setOrderItemPrepared('biru', 'ready', 'served', true),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'statusChanged' },
    });
    expect(await preparedAtOf('served')).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it('品項不屬於這張訂單時回 404', async () => {
    await expect(
      service.setOrderItemPrepared('biru', 'processing', 'served', true),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'orderItemNotFound' },
    });
    expect(await preparedAtOf('served')).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it('訂單不屬於這家店時回 404', async () => {
    await expect(
      service.setOrderItemPrepared('biru', 'elsewhere', 'foreign', true),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'orderNotFound' },
    });
    expect(await preparedAtOf('foreign')).toBeNull();
  });

  it('訂單退回待付款時清空已做好的標記，其他訂單不受影響', async () => {
    await service.setOrderItemPrepared(
      'biru',
      'reverting',
      'reverted-latte',
      true,
    );
    await service.setOrderItemPrepared('biru', 'processing', 'latte', true);

    const [reverted] = await service.applyTransitions(
      'biru',
      ['reverting'],
      'OrderPaymentDue',
    );

    expect(reverted.items.map(({ preparedAt }) => preparedAt)).toEqual([
      null,
      null,
    ]);
    expect(await preparedAtOf('reverted-latte')).toBeNull();
    expect(await preparedAtOf('reverted-mocha')).toBeNull();
    expect(await preparedAtOf('latte')).toBeInstanceOf(Date);
  });

  it('品項全數退款後拒絕標記做好，部分退款仍可標記', async () => {
    await expect(
      service.setOrderItemPrepared('biru', 'refunded', 'all-refunded', true),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'orderItemRefunded' },
    });
    expect(await preparedAtOf('all-refunded')).toBeNull();
    expect(emit).not.toHaveBeenCalled();

    await expect(
      service.setOrderItemPrepared('biru', 'refunded', 'all-refunded', false),
    ).resolves.toMatchObject({ preparedAt: null });
    await expect(
      service.setOrderItemPrepared('biru', 'refunded', 'half-refunded', true),
    ).resolves.toMatchObject({ preparedAt: expect.any(Date) });
  });

  it('最後一個品項做好時，訂單自動轉為可取餐並通知', async () => {
    await service.setOrderItemPrepared('biru', 'auto', 'auto-latte', true);
    expect(await statusOf('auto')).toMatchObject({
      order_status: 'OrderProcessing',
      ready_at: null,
    });
    expect(emit).not.toHaveBeenCalledWith(
      ORDER_STATUS_UPDATED_EVENT,
      expect.anything(),
    );

    await service.setOrderItemPrepared('biru', 'auto', 'auto-mocha', true);

    expect(await statusOf('auto')).toMatchObject({
      order_status: 'OrderPickupAvailable',
      ready_at: expect.any(Date),
    });
    expect(emit).toHaveBeenCalledWith(ORDER_STATUS_UPDATED_EVENT, {
      orderId: 'auto',
      orderStatus: 'OrderPickupAvailable',
      organizationId: 'org',
      direction: 'advance',
    });
  });

  it('全數退款的品項不必做好，其餘品項做好就轉為可取餐', async () => {
    await service.setOrderItemPrepared(
      'biru',
      'partly-refunded',
      'kept-mocha',
      true,
    );

    expect(await statusOf('partly-refunded')).toMatchObject({
      order_status: 'OrderPickupAvailable',
    });
  });

  it('可取餐時取消未做好的品項不改變狀態，取消做好的品項退回製作中', async () => {
    await service.setOrderItemPrepared('biru', 'recall', 'recall-mocha', false);
    expect(await statusOf('recall')).toMatchObject({
      order_status: 'OrderPickupAvailable',
      ready_at: expect.any(Date),
    });

    await expect(
      service.setOrderItemPrepared('biru', 'recall', 'recall-latte', false),
    ).resolves.toMatchObject({ preparedAt: null });

    expect(await statusOf('recall')).toMatchObject({
      order_status: 'OrderProcessing',
      ready_at: null,
    });
    expect(emit).toHaveBeenCalledWith(ORDER_STATUS_UPDATED_EVENT, {
      orderId: 'recall',
      orderStatus: 'OrderProcessing',
      organizationId: 'org',
      direction: 'revert',
    });
  });
});
