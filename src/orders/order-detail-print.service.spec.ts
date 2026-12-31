import { join } from 'node:path';

import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule, I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { orderDetailPrintJob } from '../db/schema/order-detail-prints.js';
import { printer as printerTable } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  PRINTER_OFFLINE_AFTER_MS,
  type PrintJobSource,
  PrintersService,
} from '../printers/printers.service.js';

import {
  ORDER_DETAIL_PRINT_EXPIRES_MS,
  OrderDetailPrintService,
} from './order-detail-print.service.js';

const response = (id: string, success: boolean, code = '') =>
  `<PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${id}</printjobid></Parameter><PrintResponse><response success="${success}" code="${code}"/></PrintResponse></ePOSPrint></PrintResponseInfo>`;

describe('OrderDetailPrintService（PGlite）', () => {
  const ORG = 'org-1';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let moduleRef: TestingModule;
  let printers: PrintersService;
  let service: OrderDetailPrintService;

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
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate printer, "order", organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, '碧露咖啡', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    printers = new PrintersService(
      db as unknown as DrizzleDB,
      { getOrThrow: () => 'http://api.test' } as unknown as ConfigService,
    );
    service = new OrderDetailPrintService(
      db as unknown as DrizzleDB,
      moduleRef.get<I18nService<I18nTranslations>>(I18nService),
      printers,
    );
  });

  const addPrinter = async (lastSeenAt: Date | null = new Date()) => {
    const [created] = await db
      .insert(printerTable)
      .values({
        digestHa1: 'x',
        id: 'printer-1',
        lastSeenAt,
        organizationId: ORG,
        purpose: 'invoice',
        username: 'biru-invoice',
      })
      .returning();

    return created;
  };

  const addOrder = (orderStatus = 'OrderProcessing') =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, discount, table_number, payment_date, order_status)
       values ('o1', '{"name":"王小明"}', 'dineIn', 'A012', 'Credit', $1, 1320, 20, 5, '2026-12-22T07:30:00Z', $2)`,
      [ORG, orderStatus],
    );

  const addItems = () =>
    client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, serving_temperature_level, sweetness_level, modifiers, add_ons)
       values ('i1', 'o1', 'm1', '拿鐵', 160, 2, 'Hot', 'HalfSugar', $1, $2), ('i2', 'o1', 'm2', '大蛋糕', 1000, 1, null, null, null, null)`,
      [
        JSON.stringify([
          {
            modifierGroupId: 'g1',
            modifierGroupName: '奶',
            modifierId: 'oat',
            modifierName: '燕麥奶',
            priceAdjustment: '20.00',
          },
        ]),
        JSON.stringify([
          {
            menuItemId: 'm3',
            menuItemName: '起司',
            modifiers: [],
            unitPrice: '20.00',
          },
        ]),
      ],
    );

  const jobs = () =>
    db
      .select({
        errorCode: orderDetailPrintJob.errorCode,
        id: orderDetailPrintJob.id,
        status: orderDetailPrintJob.status,
      })
      .from(orderDetailPrintJob)
      .orderBy(asc(orderDetailPrintJob.createdAt));

  const linesOf = (receipt: string) =>
    receipt
      .replace(/<text x="\d+"\/>/g, '|')
      .replace(/<[^>]+>/g, '')
      .split('&#10;');

  it('印出品項、選項、加購、折扣與總計，並標明不是統一發票', async () => {
    const printer = await addPrinter();
    await addOrder();
    await addItems();

    await service.enqueue('biru', 'o1');
    const [entry] = await service.poll(printer);

    expect(linesOf(entry.receipt)).toEqual([
      '碧露咖啡',
      '消費明細',
      '非統一發票，不能兌獎',
      '訂單 A012|桌號 5',
      '2026-12-22 15:30:00|信用卡',
      '-'.repeat(35),
      '拿鐵',
      '  熱 / 半糖 / 燕麥奶 +20',
      '  + 起司 +20',
      '  160 x 2|320',
      '大蛋糕',
      '  1,000 x 1|1,000',
      '-'.repeat(35),
      '折扣|-20',
      '總計|1,300',
      '',
    ]);
    expect(entry.receipt).not.toContain('<image');
  });

  it('用預購券的品項標明用券，自備杯的 5 元和優惠券分開印', async () => {
    const printer = await addPrinter();
    await addOrder();
    await client.query(
      `update "order" set subtotal = 1010, discount = 25, own_cup_discount = 5`,
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, prepaid_unit_price, order_quantity)
       values ('i1', 'o1', 'm1', '拿鐵', 10, 120, 1), ('i2', 'o1', 'm2', '大蛋糕', 1000, null, 1)`,
    );

    await service.enqueue('biru', 'o1');
    const [entry] = await service.poll(printer);

    expect(linesOf(entry.receipt).slice(6)).toEqual([
      '拿鐵',
      '  已用寄杯與餐券',
      '  10 x 1|10',
      '大蛋糕',
      '  1,000 x 1|1,000',
      '-'.repeat(35),
      '折扣|-20',
      '自備杯優惠|-5',
      '總計|985',
      '',
    ]);
  });

  it('套餐選項只印加價、客製另外印價格，沒加價的不印 0 元', async () => {
    const printer = await addPrinter();
    await addOrder();
    const optionOf = (
      menuItemName: string,
      unitPrice: string,
      modifiers: object[],
    ) => ({
      comboGroupId: menuItemName,
      listPrice: '120.00',
      menuItemId: menuItemName,
      menuItemName,
      modifiers,
      unitPrice,
    });
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity, add_ons)
       values ('set', 'o1', 'set', '套餐', 345, 1, $1)`,
      [
        JSON.stringify([
          optionOf('義大利麵', '0.00', []),
          optionOf('拿鐵', '45.00', [
            { modifierName: '大杯', priceAdjustment: '20.00' },
            { modifierName: '自備杯', priceAdjustment: '-5.00' },
          ]),
          optionOf('美式', '-5.00', [
            { modifierName: '自備杯', priceAdjustment: '-5.00' },
          ]),
        ]),
      ],
    );

    await service.enqueue('biru', 'o1');
    const [entry] = await service.poll(printer);

    expect(linesOf(entry.receipt)).toEqual(
      expect.arrayContaining([
        '  + 義大利麵',
        '  + 拿鐵 +30 / 大杯 +20 / 自備杯 -5',
        '  + 美式 / 自備杯 -5',
      ]),
    );
  });

  it('退款後列出退了幾份、已退款與退款後金額，還沒確認的退款不列', async () => {
    const printer = await addPrinter();
    await addOrder();
    await addItems();
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items) values
        ('r1', 'o1', 158, 'partial', 'manual', 'refunded', $1),
        ('r2', 'o1', 1000, 'partial', 'ecpay', 'pending', $2)`,
      [
        JSON.stringify([
          {
            amount: '158.00',
            menuItemName: '拿鐵',
            orderItemId: 'i1',
            quantity: 1,
            unitPrice: '160.00',
          },
        ]),
        JSON.stringify([
          {
            amount: '1000.00',
            menuItemName: '大蛋糕',
            orderItemId: 'i2',
            quantity: 1,
            unitPrice: '1000.00',
          },
        ]),
      ],
    );

    await service.enqueue('biru', 'o1');
    const [entry] = await service.poll(printer);
    const lines = linesOf(entry.receipt);

    expect(lines.filter((line) => line.includes('已退'))).toEqual([
      '  已退 1 份',
      '已退款|-158',
    ]);
    expect(lines).toContain('總計|1,300');
    expect(lines).toContain('退款後金額|1,142');
  });

  it.each(['OrderPaymentDue', 'OrderCancelled', 'OrderProblem'])(
    '%s 的訂單不能列印明細',
    async (orderStatus) => {
      await addPrinter();
      await addOrder(orderStatus);

      await expect(service.enqueue('biru', 'o1')).rejects.toMatchObject({
        response: { code: 'orderDetailNotPrintable' },
      });
    },
  );

  it('找不到訂單、沒有印表機或印表機離線時拒絕，不排進佇列', async () => {
    await expect(service.enqueue('biru', 'o1')).rejects.toMatchObject({
      response: { code: 'orderNotFound' },
    });

    await addOrder();
    await expect(service.enqueue('biru', 'o1')).rejects.toMatchObject({
      response: { code: 'invoicePrinterNotConfigured' },
    });

    await addPrinter(new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS - 1000));
    await expect(service.enqueue('biru', 'o1')).rejects.toMatchObject({
      response: { code: 'invoicePrinterOffline' },
    });
    expect(await jobs()).toEqual([]);
  });

  it('連按只印一張，印完後再按會再印', async () => {
    const printer = await addPrinter();
    await addOrder();

    await service.enqueue('biru', 'o1');
    await service.enqueue('biru', 'o1');
    const [entry, ...rest] = await service.poll(printer);
    expect(rest).toEqual([]);
    expect(entry.id).toMatch(/^[0-9a-f]{1,30}$/);

    await service.enqueue('biru', 'o1');
    expect(await jobs()).toHaveLength(1);

    await printers.report(printer, response(entry.id, true));
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'printed' }),
    ]);

    await service.enqueue('biru', 'o1');
    expect(await service.poll(printer)).toHaveLength(1);
  });

  it('排隊太久沒印的取消，不會在客人離開後才吐紙', async () => {
    const printer = await addPrinter();
    await addOrder();
    await service.enqueue('biru', 'o1');
    await db.update(orderDetailPrintJob).set({
      createdAt: new Date(Date.now() - ORDER_DETAIL_PRINT_EXPIRES_MS - 1000),
    });

    expect(await service.poll(printer)).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
  });

  it('還沒開始印的失敗退回佇列，可能印出一部分的不重印', async () => {
    const printer = await addPrinter();
    await addOrder();
    await service.enqueue('biru', 'o1');
    const [first] = await service.poll(printer);

    await printers.report(printer, response(first.id, false, 'EX_SPOOLER'));
    expect(await jobs()).toEqual([
      expect.objectContaining({ errorCode: 'EX_SPOOLER', status: 'queued' }),
    ]);

    const [second] = await service.poll(printer);
    await printers.report(
      printer,
      response(second.id, false, 'EPTR_REC_EMPTY'),
    );
    expect(await jobs()).toEqual([
      expect.objectContaining({
        errorCode: 'EPTR_REC_EMPTY',
        status: 'unknown',
      }),
    ]);
    expect(await service.poll(printer)).toEqual([]);
  });

  it('和發票共用印表機：一起送出、結果各自認領，另一個來源失敗也照印', async () => {
    const printer = await addPrinter();
    await addOrder();
    const invoices = {
      poll: vi
        .fn<PrintJobSource['poll']>()
        .mockResolvedValueOnce([{ id: 'invoice-1', receipt: '<text/>' }])
        .mockRejectedValueOnce(new Error('ecpay down')),
      report: vi.fn<PrintJobSource['report']>(async (_printer, results) =>
        results.filter(({ printJobId }) => printJobId !== 'invoice-1'),
      ),
    };
    printers.registerSource('invoice', invoices);

    await service.enqueue('biru', 'o1');
    const request = await printers.poll(printer);
    const [job] = await jobs();
    expect(request).toContain('<printjobid>invoice-1</printjobid>');
    expect(request).toContain(`<printjobid>${job.id}</printjobid>`);

    await printers.report(printer, response('invoice-1', true));
    expect(await jobs()).toEqual([expect.objectContaining({ status: 'sent' })]);
    await printers.report(printer, response(job.id, true));
    expect(
      await db
        .select({ status: orderDetailPrintJob.status })
        .from(orderDetailPrintJob)
        .where(eq(orderDetailPrintJob.id, job.id)),
    ).toEqual([{ status: 'printed' }]);

    await service.enqueue('biru', 'o1');
    await expect(printers.poll(printer)).resolves.toContain('<printjobid>');
  });
});
