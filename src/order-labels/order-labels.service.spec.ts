import { join } from 'node:path';

import type { PGlite } from '@electric-sql/pglite';
import { Test, type TestingModule } from '@nestjs/testing';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule, I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { orderLabelJob } from '../db/schema/order-labels.js';
import { printer } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { PRINTER_OFFLINE_AFTER_MS } from '../printers/printers.service.js';

import {
  LABEL_PRINT_EXPIRES_MS,
  OrderLabelsService,
} from './order-labels.service.js';

const MINUTE_MS = 60 * 1000;
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * MINUTE_MS);

describe('OrderLabelsService（PGlite）', () => {
  const ORG = 'org-1';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let moduleRef: TestingModule;
  let service: OrderLabelsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
      ],
    }).compile();
    service = new OrderLabelsService(
      db as unknown as DrizzleDB,
      moduleRef.get<I18nService<I18nTranslations>>(I18nService),
    );
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate printer, "order", organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ($1, '碧露咖啡', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
              ('org-2', '二店', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段')`,
      [ORG],
    );
  });

  const addPrinter = (lastSeenAt = new Date()) =>
    db.insert(printer).values({
      digestHa1: 'x',
      id: 'label-1',
      lastSeenAt,
      organizationId: ORG,
      purpose: 'label',
      username: 'biru-label',
    });

  const addOrder = async ({
    firedAt = minutesAgo(1),
    id = 'o1',
    mode = 'pickup',
    orderStatus = 'OrderProcessing',
    quantity = 2,
  }: {
    firedAt?: Date | null;
    id?: string;
    mode?: string;
    orderStatus?: string;
    quantity?: number;
  } = {}) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status, fired_at)
       values ($1, '{"name":"王小明"}', $2, 'A012', 'Cash', $3, 320, $4, $5)`,
      [id, mode, ORG, orderStatus, firedAt?.toISOString() ?? null],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, serving_temperature_level, sweetness_level)
       values ($1, $2, 'm1', '拿鐵', 160, $3, 'LessIce', 'HalfSugar')`,
      [`${id}-i1`, id, quantity],
    );
  };

  const jobs = () =>
    db
      .select({
        copy: orderLabelJob.copy,
        status: orderLabelJob.status,
        unit: orderLabelJob.unit,
      })
      .from(orderLabelJob)
      .orderBy(asc(orderLabelJob.copy), asc(orderLabelJob.unit));

  const statuses = async () => (await jobs()).map(({ status }) => status);

  const claim = async (organizationId = ORG, limit = 10) => {
    const ids: string[] = [];
    while (ids.length < limit) {
      const id = await service.next(organizationId);
      if (!id || !(await service.take(organizationId, id, 8))) break;
      ids.push(id);
    }

    return ids.map((id) => ({ id }));
  };

  const printAll = async () => {
    const entries = await claim();
    for (const { id } of entries)
      await service.report(ORG, { id, outcome: 'printed' });

    return entries;
  };

  const errorKeyOf = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: { getResponse?: () => unknown }) =>
        JSON.stringify(error.getResponse?.() ?? String(error)),
    );

  describe('next 與 take', () => {
    it('開始製作的外帶訂單每一份排一張，印完不再印', async () => {
      await addOrder();

      expect(await printAll()).toHaveLength(2);
      expect(await statuses()).toEqual(['printed', 'printed']);
      expect(await claim()).toEqual([]);
    });

    it.each([
      ['內用', { mode: 'dineIn' }],
      ['還沒開火', { firedAt: null }],
      ['還沒付款', { orderStatus: 'OrderPaymentDue' }],
      ['已經做好', { orderStatus: 'OrderPickupAvailable' }],
      ['開火太久', { firedAt: minutesAgo(31) }],
    ])('%s的訂單不排', async (_, overrides) => {
      await addOrder(overrides);

      expect(await claim()).toEqual([]);
      expect(await jobs()).toEqual([]);
    });

    it('不會取到別間門市的杯貼', async () => {
      await addOrder();

      expect(await claim('org-2')).toEqual([]);
      expect(await jobs()).toEqual([]);
    });

    it('關掉自動列印就不排，補印照樣印', async () => {
      await addPrinter();
      await addOrder();
      await service.updateSetting(ORG, {
        autoPrint: false,
        heightMm: 25,
        widthMm: 50,
      });
      expect(await claim()).toEqual([]);

      await service.reprint(ORG, 'o1');

      expect(await claim()).toHaveLength(2);
    });

    it('先開火的訂單先印，並照要求的張數分批', async () => {
      await addOrder({ firedAt: minutesAgo(1), id: 'late', quantity: 1 });
      await addOrder({ firedAt: minutesAgo(5), id: 'early' });

      const batches: number[] = [];
      const printedOrderIds: string[] = [];
      for (;;) {
        const entries = await claim(ORG, 2);
        if (!entries.length) break;
        batches.push(entries.length);
        for (const { id } of entries) {
          await service.report(ORG, { id, outcome: 'printed' });
          const [job] = await db
            .select()
            .from(orderLabelJob)
            .where(eq(orderLabelJob.id, id));
          printedOrderIds.push(job.orderId);
        }
      }

      expect(batches).toEqual([2, 1]);
      expect(printedOrderIds).toEqual(['early', 'early', 'late']);
    });

    it('確定沒印出來的重送同一張；結果不明的不自動重印', async () => {
      await addOrder();
      const [first, second] = await claim();

      await service.report(ORG, {
        errorCode: '410',
        id: first.id,
        outcome: 'notStarted',
      });
      await service.report(ORG, { id: second.id, outcome: 'unknown' });

      const retried = await claim();
      expect(retried.map(({ id }) => id)).toEqual([first.id]);
      expect((await statuses()).toSorted()).toEqual(['sent', 'unknown']);
    });

    it('結果不明的不退回佇列，之後回報印好仍會更新', async () => {
      await addOrder({ quantity: 1 });
      const [{ id }] = await claim();

      await service.report(ORG, { id, outcome: 'unknown' });
      await service.report(ORG, { id, outcome: 'notStarted' });
      expect(await statuses()).toEqual(['unknown']);
      await service.report(ORG, { id, outcome: 'printed' });
      expect(await statuses()).toEqual(['printed']);
    });

    it('拿圖才記為送出，回報前可以重拿同一張', async () => {
      await addOrder({ quantity: 1 });
      const id = (await service.next(ORG))!;
      expect(await statuses()).toEqual(['queued']);

      const png = (await service.take(ORG, id, 300 / 25.4))!;
      // 40mm 寬；高 30mm 扣掉上邊界 3mm 與下邊界 (30+3)×6%
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([472, 294]);
      expect(await statuses()).toEqual(['sent']);
      expect(await service.take(ORG, id, 300 / 25.4)).toEqual(png);

      expect(await service.take('org-2', id, 8)).toBeNull();
      await service.report(ORG, { id, outcome: 'printed' });
      expect(await service.take(ORG, id, 8)).toBeNull();
    });

    it('別間門市不能回報這間的結果', async () => {
      await addOrder({ quantity: 1 });
      const [{ id }] = await claim();

      await service.report('org-2', { id, outcome: 'printed' });

      expect(await statuses()).toEqual(['sent']);
    });

    it('一直印不出來的過期後取消', async () => {
      await addOrder({ quantity: 1 });
      const [{ id }] = await claim();
      await service.report(ORG, { id, outcome: 'notStarted' });
      const past = new Date(Date.now() - LABEL_PRINT_EXPIRES_MS - MINUTE_MS);
      await db.update(orderLabelJob).set({ createdAt: past });
      await client.query('update "order" set fired_at = $1', [
        past.toISOString(),
      ]);

      expect(await claim()).toEqual([]);
      expect(await statuses()).toEqual(['cancelled']);
    });

    it('重新開火時，印過的不重印，過期取消的重新排入', async () => {
      await addOrder({ firedAt: minutesAgo(20) });
      const [first, second] = await claim();
      await service.report(ORG, { id: first.id, outcome: 'printed' });
      await db
        .update(orderLabelJob)
        .set({ finishedAt: new Date(), status: 'cancelled' })
        .where(eq(orderLabelJob.id, second.id));

      await client.query('update "order" set fired_at = $1', [
        minutesAgo(1).toISOString(),
      ]);

      const entries = await claim();
      expect(entries.map(({ id }) => id)).toEqual([second.id]);
    });

    it('排入後才退掉的份數不印', async () => {
      await addOrder();
      const [first, second] = await claim();
      for (const { id } of [first, second])
        await service.report(ORG, { id, outcome: 'notStarted' });
      await client.query(
        `insert into refund (id, order_id, scope, channel, amount, items)
         values ('r1', 'o1', 'partial', 'manual', 160, '[{"orderItemId":"o1-i1","quantity":1}]')`,
      );

      expect(await claim()).toHaveLength(1);
    });
  });

  describe('reprint', () => {
    it('只補印指定的那張，還在排隊時再按不會多一張', async () => {
      await addPrinter();
      await addOrder();
      await printAll();
      const key = { orderItemId: 'o1-i1', part: 0, unit: 2 };

      await service.reprint(ORG, 'o1', [key]);
      await service.reprint(ORG, 'o1', [key]);

      expect(await jobs()).toEqual([
        { copy: 'original', status: 'printed', unit: 1 },
        { copy: 'original', status: 'printed', unit: 2 },
        { copy: 'reprint', status: 'queued', unit: 2 },
      ]);
      expect(await printAll()).toHaveLength(1);

      await service.reprint(ORG, 'o1', [key]);
      expect(await printAll()).toHaveLength(1);
    });

    it('正本還沒印就按補印，不會印兩份', async () => {
      await addPrinter();
      await addOrder();

      await service.reprint(ORG, 'o1');

      expect(await printAll()).toHaveLength(2);
      expect(await printAll()).toHaveLength(0);
    });

    it('做好的訂單也能補印', async () => {
      await addPrinter();
      await addOrder({ orderStatus: 'OrderPickupAvailable', quantity: 1 });

      await service.reprint(ORG, 'o1');

      expect(await printAll()).toHaveLength(1);
    });

    it('不能印的訂單、不存在的杯貼與沒有可用的標籤機都會擋下', async () => {
      await addOrder();
      await addOrder({ id: 'dine-in', mode: 'dineIn' });

      expect(await errorKeyOf(service.reprint(ORG, 'dine-in'))).toContain(
        'orderLabelsNotPrintable',
      );
      expect(await errorKeyOf(service.reprint('org-2', 'o1'))).toContain(
        'orderLabelsNotPrintable',
      );
      expect(
        await errorKeyOf(
          service.reprint(ORG, 'o1', [
            { orderItemId: 'o1-i1', part: 0, unit: 3 },
          ]),
        ),
      ).toContain('orderItemNotFound');
      expect(await errorKeyOf(service.reprint(ORG, 'o1'))).toContain(
        'labelPrinterNotConfigured',
      );

      await addPrinter(new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS - 1000));
      expect(await errorKeyOf(service.reprint(ORG, 'o1'))).toContain(
        'labelPrinterOffline',
      );
      expect(await jobs()).toEqual([]);
    });
  });

  it('list 列出每張的內容與最近一次的狀態', async () => {
    await addOrder();
    expect(await service.list(ORG, 'o1')).toMatchObject({
      configured: false,
      labels: [{ status: null }, { status: null }],
      online: false,
    });

    await addPrinter();
    await printAll();
    await service.reprint(ORG, 'o1', [
      { orderItemId: 'o1-i1', part: 0, unit: 1 },
    ]);

    expect(await service.list(ORG, 'o1')).toEqual({
      configured: true,
      labels: [
        {
          count: 2,
          details: ['少冰', '半糖'],
          index: 1,
          name: '拿鐵',
          orderItemId: 'o1-i1',
          part: 0,
          status: 'queued',
          unit: 1,
        },
        {
          count: 2,
          details: ['少冰', '半糖'],
          index: 2,
          name: '拿鐵',
          orderItemId: 'o1-i1',
          part: 0,
          status: 'printed',
          unit: 2,
        },
      ],
      online: true,
    });
  });

  it('設定各門市分開，沒設定過的用預設值', async () => {
    const setting = { autoPrint: false, heightMm: 40, widthMm: 50 };
    await service.updateSetting(ORG, { ...setting, heightMm: 30 });
    await service.updateSetting(ORG, setting);

    expect(await service.setting(ORG)).toEqual(setting);
    expect(await service.setting('org-2')).toEqual({
      autoPrint: true,
      heightMm: 30,
      widthMm: 40,
    });
  });

  it('預覽回傳指定尺寸的 PNG', () => {
    const { image } = service.preview({ heightMm: 25, widthMm: 50 });
    const png = Buffer.from(image.split(',')[1], 'base64');

    expect(image).toMatch(/^data:image\/png;base64,/);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([400, 200]);
  });
});
