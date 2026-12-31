import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { I18nContext, type I18nService } from 'nestjs-i18n';
import { migrate } from 'drizzle-orm/pglite/migrator';

import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { createPGlite } from '../../test/pglite.js';
import type { SalesReportPageQueryDto } from './dto/sales-report.dto.js';
import {
  SalesReportService,
  UNCATEGORIZED_KEY,
} from './sales-report.service.js';

const i18n = {
  t: (key: string, { lang }: { lang: string }) =>
    key
      .split('.')
      .slice(1)
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)[part],
        JSON.parse(
          readFileSync(
            new URL(`../i18n/${lang}/common.json`, import.meta.url),
            'utf8',
          ),
        ),
      ),
} as unknown as I18nService<I18nTranslations>;

const UNCATEGORIZED_NAME = {
  en: 'Uncategorized',
  ja: '未分類',
  ko: '미분류',
  'zh-CN': '未分类',
  'zh-TW': '未分類',
};

describe('SalesReportService', () => {
  let client: PGlite;
  let service: SalesReportService;

  const range = {
    since: '2026-09-30T00:00:00+08:00',
    until: '2026-10-03T00:00:00+08:00',
  };

  const noSales = { orders: 0, revenue: 0, discount: 0, refunded: 0, net: 0 };

  const addOrder = (
    id: string,
    {
      discount = null,
      mode = 'counter',
      orderDate = '2026-10-01T02:00:00Z',
      orderStatus = 'OrderDelivered',
      paymentDate = null,
      paymentMethod = 'Cash',
      sellerId = 'org',
      subtotal,
    }: {
      discount?: number | null;
      mode?: string;
      orderDate?: string;
      orderStatus?: string;
      paymentDate?: string | null;
      paymentMethod?: string;
      sellerId?: string;
      subtotal: number;
    },
  ) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, discount, order_date, payment_date)
       values ($1, '{"name":"客人"}', $2, '1', $3, $4, $5, $6, $7, $8::timestamptz at time zone 'UTC', $9::timestamptz at time zone 'UTC')`,
      [
        id,
        mode,
        orderStatus,
        paymentMethod,
        sellerId,
        subtotal,
        discount,
        orderDate,
        paymentDate,
      ],
    );

  const addRefund = (
    id: string,
    orderId: string,
    amount: number,
    createdAt: string,
    status = 'refunded',
    items: unknown[] | null = null,
  ) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, created_at, items)
       values ($1, $2, $3, 'partial', 'manual', $4, $5::timestamptz at time zone 'UTC', $6)`,
      [id, orderId, amount, status, createdAt, items && JSON.stringify(items)],
    );

  const addOrderItem = (
    id: string,
    orderId: string,
    menuItemId: string,
    menuItemName: string,
    orderQuantity: number,
    unitPrice: number,
    addOns: unknown[] = [],
    discount: number | null = null,
  ) =>
    client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, add_ons, discount)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        orderId,
        menuItemId,
        menuItemName,
        orderQuantity,
        unitPrice,
        JSON.stringify(addOns),
        discount,
      ],
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new SalesReportService(db as unknown as DrizzleDB, i18n);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('cents', 'Cents', 'cents', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('items', 'Items', 'items', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('lines', 'Lines', 'lines', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('refunds', 'Refunds', 'refunds', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('catalog', 'Catalog', 'catalog', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', 'items', '{"zh-TW":"菜單"}');
       insert into catalog_section (id, parent_catalog_section_id, name) values
         ('coffee', null, '{"zh-TW":"咖啡"}'),
         ('extras', 'coffee', '{"zh-TW":"加料"}');
       insert into menu_section (id, menu_id, catalog_section_id) values
         ('coffee', 'menu', 'coffee'),
         ('extras', 'menu', 'extras');
       insert into catalog_item (id, catalog_section_id, name) values
         ('latte', 'coffee', '{"zh-TW":"拿鐵","en":"Latte"}'),
         ('oat', 'extras', '{"zh-TW":"燕麥奶"}'),
         ('cake', null, '{"zh-TW":"蛋糕"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('latte', 'menu', 'latte'),
         ('oat', 'menu', 'oat'),
         ('cake', 'menu', 'cake');`,
    );
    // 名稱與分類讀品牌目錄

    await addOrder('before-midnight', {
      discount: 10,
      paymentDate: '2026-09-30T15:30:00Z',
      subtotal: 100,
    });
    await addOrder('after-midnight', {
      mode: 'pickup',
      orderStatus: 'OrderProcessing',
      paymentDate: '2026-09-30T16:30:00Z',
      paymentMethod: 'Credit',
      subtotal: 200,
    });
    await addOrder('returned-unpaid-date', {
      orderStatus: 'OrderReturned',
      subtotal: 50,
    });
    await addOrder('awaiting-payment', {
      orderStatus: 'OrderPaymentDue',
      subtotal: 1000,
    });
    await addOrder('cancelled', {
      orderStatus: 'OrderCancelled',
      subtotal: 1000,
    });
    await addOrder('before-range', {
      paymentDate: '2026-09-29T15:59:00Z',
      subtotal: 1000,
    });
    await addOrder('other-store', { sellerId: 'other', subtotal: 1000 });

    await addRefund('refund', 'after-midnight', 50, '2026-10-02T03:00:00Z');
    await addRefund(
      'pending-refund',
      'before-midnight',
      30,
      '2026-10-02T03:00:00Z',
      'pending',
    );
    await addRefund('other-refund', 'other-store', 500, '2026-10-02T03:00:00Z');

    await addOrder('cents-credit', {
      paymentMethod: 'Credit',
      sellerId: 'cents',
      subtotal: 0.3,
    });
    await addOrder('cents-cash', { sellerId: 'cents', subtotal: 0.1 });
    await addRefund(
      'cents-refund',
      'cents-credit',
      0.1,
      '2026-10-02T03:00:00Z',
      'settled',
    );

    await addOrder('items-a', {
      discount: 30,
      sellerId: 'items',
      subtotal: 300,
    });
    await addOrderItem('items-a-latte', 'items-a', 'latte', '拿鐵', 2, 120, [
      {
        menuItemId: 'oat',
        menuItemName: '燕麥奶',
        unitPrice: '15.00',
        modifiers: [{ priceAdjustment: '5.00' }],
      },
    ]);
    await addOrderItem('items-a-cake', 'items-a', 'cake', '蛋糕', 1, 60);
    await addOrder('items-b', { sellerId: 'items', subtotal: 50 });
    await addOrderItem('items-b-gone', 'items-b', 'gone', '已下架', 1, 50);
    await addRefund(
      'items-refund',
      'items-a',
      108,
      '2026-10-02T03:00:00Z',
      'refunded',
      [{ orderItemId: 'items-a-latte', quantity: 1, amount: '120' }],
    );
    await addRefund(
      'items-pending-refund',
      'items-a',
      54,
      '2026-10-02T03:00:00Z',
      'pending',
      [{ orderItemId: 'items-a-cake', quantity: 1, amount: '60' }],
    );

    const addLineDiscountOrder = async (id: string, sellerId: string) => {
      await addOrder(id, { discount: 30, sellerId, subtotal: 300 });
      await addOrderItem(
        `${id}-latte`,
        id,
        'latte',
        '拿鐵',
        2,
        120,
        [
          {
            menuItemId: 'oat',
            menuItemName: '燕麥奶',
            unitPrice: '15.00',
            modifiers: [{ priceAdjustment: '5.00' }],
          },
        ],
        0,
      );
      await addOrderItem(`${id}-cake`, id, 'cake', '蛋糕', 1, 60, [], 30);
    };
    await addLineDiscountOrder('lines-a', 'lines');
    await addOrder('lines-old', {
      discount: 10,
      sellerId: 'lines',
      subtotal: 100,
    });
    await addOrderItem('lines-old-latte', 'lines-old', 'latte', '拿鐵', 1, 50);
    await addOrderItem('lines-old-cake', 'lines-old', 'cake', '蛋糕', 1, 50);
    await addOrder('lines-mixed', {
      discount: 10,
      sellerId: 'lines',
      subtotal: 100,
    });
    await addOrderItem(
      'lines-mixed-latte',
      'lines-mixed',
      'latte',
      '拿鐵',
      1,
      50,
      [],
      3,
    );
    await addOrderItem(
      'lines-mixed-cake',
      'lines-mixed',
      'cake',
      '蛋糕',
      1,
      50,
    );

    await addLineDiscountOrder('refunds-full', 'refunds');
    await addRefund(
      'refunds-full-refund',
      'refunds-full',
      270,
      '2026-10-02T03:00:00Z',
      'refunded',
      [
        { orderItemId: 'refunds-full-latte', quantity: 2, amount: '240' },
        { orderItemId: 'refunds-full-cake', quantity: 1, amount: '60' },
      ],
    );
    await addLineDiscountOrder('refunds-cake', 'refunds');
    await addRefund(
      'refunds-cake-refund',
      'refunds-cake',
      30,
      '2026-10-02T03:00:00Z',
      'refunded',
      [{ orderItemId: 'refunds-cake-cake', quantity: 1, amount: '60' }],
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('依店家時區日期分組，退款依退款日歸期並從淨額扣除，只計本店的計入訂單', async () => {
    await expect(
      service.getSalesReport('org', { ...range, groupBy: 'day' }),
    ).resolves.toEqual({
      groupBy: 'day',
      rows: [
        {
          key: '2026-09-30',
          orders: 1,
          revenue: 90,
          discount: 10,
          refunded: 0,
          net: 90,
        },
        {
          key: '2026-10-01',
          orders: 2,
          revenue: 250,
          discount: 0,
          refunded: 0,
          net: 250,
        },
        {
          key: '2026-10-02',
          orders: 0,
          revenue: 0,
          discount: 0,
          refunded: 50,
          net: -50,
        },
      ],
      total: 3,
      totals: { orders: 3, revenue: 340, discount: 10, refunded: 50, net: 290 },
      staffSales: noSales,
    });
  });

  it('依店家時區小時分組並由小到大排序', async () => {
    const { rows } = await service.getSalesReport('org', {
      ...range,
      groupBy: 'hour',
    });

    expect(
      rows.map(({ key, refunded, revenue }) => [key, revenue, refunded]),
    ).toEqual([
      ['0', 200, 0],
      ['10', 50, 0],
      ['11', 0, 50],
      ['23', 90, 0],
    ]);
  });

  it('依付款方式分組時退款歸到原訂單的付款方式，依營收由大到小排序', async () => {
    const { rows } = await service.getSalesReport('org', {
      ...range,
      groupBy: 'paymentMethod',
    });

    expect(rows).toEqual([
      {
        key: 'Credit',
        orders: 1,
        revenue: 200,
        discount: 0,
        refunded: 50,
        net: 150,
      },
      {
        key: 'Cash',
        orders: 2,
        revenue: 140,
        discount: 10,
        refunded: 0,
        net: 140,
      },
    ]);
  });

  it('依點餐方式分組', async () => {
    const { rows } = await service.getSalesReport('org', {
      ...range,
      groupBy: 'mode',
    });

    expect(rows.map(({ key, net, orders }) => [key, orders, net])).toEqual([
      ['pickup', 1, 150],
      ['counter', 2, 140],
    ]);
  });

  it('已結算的退款也計入，金額沒有浮點誤差', async () => {
    await expect(
      service.getSalesReport('cents', { ...range, groupBy: 'paymentMethod' }),
    ).resolves.toEqual({
      groupBy: 'paymentMethod',
      rows: [
        {
          key: 'Credit',
          orders: 1,
          revenue: 0.3,
          discount: 0,
          refunded: 0.1,
          net: 0.2,
        },
        {
          key: 'Cash',
          orders: 1,
          revenue: 0.1,
          discount: 0,
          refunded: 0,
          net: 0.1,
        },
      ],
      total: 2,
      totals: { orders: 2, revenue: 0.4, discount: 0, refunded: 0.1, net: 0.3 },
      staffSales: noSales,
    });
  });

  it('依品項分組時整單折扣依小計分攤、退款依退款明細分攤，加購計入加購品項', async () => {
    await expect(
      service.getSalesReport('items', { ...range, groupBy: 'menuItem' }),
    ).resolves.toEqual({
      groupBy: 'menuItem',
      rows: [
        {
          key: 'latte',
          name: { 'zh-TW': '拿鐵', en: 'Latte' },
          orders: 1,
          quantity: 2,
          refundedQuantity: 1,
          likes: 0,
          dislikes: 0,
          revenue: 180,
          discount: 20,
          refunded: 90,
          net: 90,
        },
        {
          key: 'cake',
          name: { 'zh-TW': '蛋糕' },
          orders: 1,
          quantity: 1,
          refundedQuantity: 0,
          likes: 0,
          dislikes: 0,
          revenue: 54,
          discount: 6,
          refunded: 0,
          net: 54,
        },
        {
          key: 'gone',
          name: { 'zh-TW': '已下架' },
          orders: 1,
          quantity: 1,
          refundedQuantity: 0,
          likes: 0,
          dislikes: 0,
          revenue: 50,
          discount: 0,
          refunded: 0,
          net: 50,
        },
        {
          key: 'oat',
          name: { 'zh-TW': '燕麥奶' },
          orders: 1,
          quantity: 2,
          refundedQuantity: 1,
          likes: 0,
          dislikes: 0,
          revenue: 36,
          discount: 4,
          refunded: 18,
          net: 18,
        },
      ],
      total: 4,
      totals: {
        orders: 2,
        revenue: 320,
        discount: 30,
        refunded: 108,
        net: 212,
      },
      staffSales: noSales,
    });
  });

  it('依品項分組時列出計入訂單中該品項收到的讚與倒讚數，不計被排除的訂單、其他門市與加購', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('feedback', 'Feedback', 'feedback', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('feedback-other', 'Feedback Other', 'feedback-other', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    const addReview = async (
      orderId: string,
      organizationId: string,
      items: [string, boolean][],
    ) => {
      await client.query(
        `insert into order_review (id, order_id, organization_id, rating) values ($1, $1, $2, 4)`,
        [orderId, organizationId],
      );
      for (const [orderItemId, liked] of items)
        await client.query(
          `insert into order_review_item (id, review_id, order_item_id, liked) values ($1, $2, $1, $3)`,
          [orderItemId, orderId, liked],
        );
    };
    const oat = {
      menuItemId: 'oat',
      menuItemName: '燕麥奶',
      unitPrice: '15.00',
      modifiers: [],
    };

    await addOrder('fb-a', { sellerId: 'feedback', subtotal: 180 });
    await addOrderItem('fb-a-latte', 'fb-a', 'latte', '拿鐵', 1, 120, [oat]);
    await addOrderItem('fb-a-cake', 'fb-a', 'cake', '蛋糕', 1, 60);
    await addReview('fb-a', 'feedback', [
      ['fb-a-latte', true],
      ['fb-a-cake', false],
    ]);
    await addOrder('fb-b', { sellerId: 'feedback', subtotal: 240 });
    await addOrderItem('fb-b-latte', 'fb-b', 'latte', '拿鐵', 2, 120);
    await addReview('fb-b', 'feedback', [['fb-b-latte', true]]);
    await addOrder('fb-c', { sellerId: 'feedback', subtotal: 50 });
    await addOrderItem('fb-c-gone', 'fb-c', 'gone', '已下架', 1, 50);
    await addOrder('fb-cancelled', {
      orderStatus: 'OrderCancelled',
      sellerId: 'feedback',
      subtotal: 120,
    });
    await addOrderItem(
      'fb-cancelled-latte',
      'fb-cancelled',
      'latte',
      '拿鐵',
      1,
      120,
    );
    await addReview('fb-cancelled', 'feedback', [
      ['fb-cancelled-latte', false],
    ]);
    await addOrder('fb-other', { sellerId: 'feedback-other', subtotal: 60 });
    await addOrderItem('fb-other-cake', 'fb-other', 'cake', '蛋糕', 1, 60);
    await addReview('fb-other', 'feedback-other', [['fb-other-cake', false]]);

    const feedbackOf = async (groupBy: 'menuItem' | 'category') =>
      (await service.getSalesReport('feedback', { ...range, groupBy })).rows
        .map(({ key, likes, dislikes }) => [key, likes, dislikes])
        .sort(([a], [b]) => String(a).localeCompare(String(b)));

    await expect(feedbackOf('menuItem')).resolves.toEqual([
      ['cake', 0, 1],
      ['gone', 0, 0],
      ['latte', 2, 0],
      ['oat', 0, 0],
    ]);
    await expect(feedbackOf('category')).resolves.toEqual([
      ['coffee', 2, 0],
      ['extras', 0, 0],
      [UNCATEGORIZED_KEY, 0, 1],
    ]);
  });

  describe('分頁、排序與篩選', () => {
    const itemKeys = async (
      query: Partial<SalesReportPageQueryDto>,
      lang?: string,
    ) => {
      if (lang)
        vi.spyOn(I18nContext, 'current').mockReturnValue({
          lang,
        } as unknown as I18nContext);
      const report = await service.getSalesReport('items', {
        ...range,
        groupBy: 'menuItem',
        ...query,
      });
      vi.restoreAllMocks();

      return { ...report, keys: report.rows.map(({ key }) => key) };
    };

    it('依 limit／offset 取一頁，total 為篩選後的列數，totals 仍是整份報表', async () => {
      const all = await itemKeys({});
      const page = await itemKeys({ limit: 2, offset: 1 });

      expect(page.keys).toEqual(['cake', 'gone']);
      expect(page.total).toBe(4);
      expect(page.totals).toEqual(all.totals);
      expect(page.rows[0]).toEqual(all.rows[1]);

      const filtered = await itemKeys({
        filterField: 'revenue',
        filterOperator: '>=',
        filterValue: '50',
        limit: 1,
      });
      expect(filtered.keys).toEqual(['latte']);
      expect(filtered.total).toBe(3);
      expect(filtered.totals).toEqual(all.totals);
    });

    it('依數值欄位排序，同值時維持預設順序', async () => {
      expect(
        (await itemKeys({ sortBy: 'quantity', sortDirection: 'desc' })).keys,
      ).toEqual(['latte', 'oat', 'cake', 'gone']);
    });

    it('名稱依請求語系的文字篩選與快速搜尋', async () => {
      expect(
        (
          await itemKeys(
            {
              filterField: 'name',
              filterOperator: 'contains',
              filterValue: 'latte',
            },
            'en',
          )
        ).keys,
      ).toEqual(['latte']);
      expect(
        (await itemKeys({ quickFilterValue: '拿鐵' }, 'zh-TW')).keys,
      ).toEqual(['latte']);
      expect(
        (
          await itemKeys(
            {
              filterField: 'name',
              filterOperator: 'contains',
              filterValue: 'latte',
            },
            'zh-TW',
          )
        ).keys,
      ).toEqual([]);
      expect(
        (
          await itemKeys(
            {
              filterField: 'name',
              filterOperator: 'equals',
              filterValue: '拿鐵',
            },
            'zh-TW',
          )
        ).keys,
      ).toEqual(['latte']);
      expect(
        (
          await itemKeys(
            { sortBy: 'name', sortDirection: 'asc', limit: 1 },
            'en',
          )
        ).keys,
      ).toEqual(['latte']);
    });

    it('未分類列依請求語系的「未分類」篩選與快速搜尋', async () => {
      expect(
        (
          await itemKeys(
            { groupBy: 'category', quickFilterValue: '未分類' },
            'zh-TW',
          )
        ).keys,
      ).toEqual([UNCATEGORIZED_KEY]);
      expect(
        (
          await itemKeys(
            {
              groupBy: 'category',
              filterField: 'name',
              filterOperator: 'equals',
              filterValue: 'Uncategorized',
            },
            'en',
          )
        ).keys,
      ).toEqual([UNCATEGORIZED_KEY]);
    });

    it('依小時分組時 key 依數值排序', async () => {
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
         values ('hours', 'Hours', 'hours', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      );
      await addOrder('hours-9', {
        orderDate: '2026-10-01T01:00:00Z',
        sellerId: 'hours',
        subtotal: 10,
      });
      await addOrder('hours-10', { sellerId: 'hours', subtotal: 20 });

      const keys = async (sortDirection: 'asc' | 'desc') =>
        (
          await service.getSalesReport('hours', {
            ...range,
            groupBy: 'hour',
            sortBy: 'key',
            sortDirection,
          })
        ).rows.map(({ key }) => key);

      expect(await keys('asc')).toEqual(['9', '10']);
      expect(await keys('desc')).toEqual(['10', '9']);
    });

    const groupKeys = async (
      groupBy: SalesReportPageQueryDto['groupBy'],
      query: Partial<SalesReportPageQueryDto>,
    ) =>
      (
        await service.getSalesReport('org', { ...range, groupBy, ...query })
      ).rows.map(({ key }) => key);

    it('依日分組時 key 依店家時區日期篩選，跨月的邊界落在正確的一天', async () => {
      const dayKeys = (
        filterOperator: SalesReportPageQueryDto['filterOperator'],
        filterValue: string,
      ) =>
        groupKeys('day', { filterField: 'key', filterOperator, filterValue });

      expect(await dayKeys('is', '2026-10-01')).toEqual(['2026-10-01']);
      expect(await dayKeys('not', '2026-10-01')).toEqual([
        '2026-09-30',
        '2026-10-02',
      ]);
      expect(await dayKeys('before', '2026-10-01')).toEqual(['2026-09-30']);
      expect(await dayKeys('onOrBefore', '2026-09-30')).toEqual(['2026-09-30']);
      expect(await dayKeys('after', '2026-09-30')).toEqual([
        '2026-10-01',
        '2026-10-02',
      ]);
      expect(await dayKeys('onOrAfter', '2026-10-02')).toEqual(['2026-10-02']);
      expect(await dayKeys('isEmpty', '')).toEqual([]);
      expect(await dayKeys('contains', '2026-10-01')).toHaveLength(3);
      expect(await dayKeys('is', 'abc')).toHaveLength(3);
    });

    it('依小時分組時 key 依數值篩選', async () => {
      const hourKeys = (
        filterOperator: SalesReportPageQueryDto['filterOperator'],
        filterValue: string,
      ) =>
        groupKeys('hour', { filterField: 'key', filterOperator, filterValue });

      expect(await hourKeys('>=', '10')).toEqual(['10', '11', '23']);
      expect(await hourKeys('=', '0')).toEqual(['0']);
      expect(await hourKeys('isAnyOf', '0,23')).toEqual(['0', '23']);
    });

    it('依付款方式或點餐方式分組時 key 依列舉值篩選', async () => {
      expect(
        await groupKeys('paymentMethod', {
          filterField: 'key',
          filterOperator: 'is',
          filterValue: 'Cash',
        }),
      ).toEqual(['Cash']);
      expect(
        await groupKeys('paymentMethod', {
          filterField: 'key',
          filterOperator: 'isAnyOf',
          filterValue: 'Credit,ApplePay',
        }),
      ).toEqual(['Credit']);
      expect(
        await groupKeys('mode', {
          filterField: 'key',
          filterOperator: 'not',
          filterValue: 'counter',
        }),
      ).toEqual(['pickup']);
      expect(
        await groupKeys('mode', {
          filterField: 'key',
          filterOperator: 'contains',
          filterValue: 'pick',
        }),
      ).toEqual(['pickup', 'counter']);
    });

    it('只篩選該分組顯示的欄位，其餘欄位的條件略過', async () => {
      expect(
        (
          await itemKeys({
            filterField: 'key',
            filterOperator: 'equals',
            filterValue: 'latte',
          })
        ).keys,
      ).toHaveLength(4);
      expect(
        await groupKeys('day', {
          filterField: 'name',
          filterOperator: 'isNotEmpty',
        }),
      ).toHaveLength(3);
      expect(
        await groupKeys('day', {
          filterField: 'quantity',
          filterOperator: '>',
          filterValue: '0',
        }),
      ).toHaveLength(3);
    });

    it('只依該分組顯示的欄位排序，其餘欄位的排序略過', async () => {
      expect(
        (await itemKeys({ sortBy: 'key', sortDirection: 'desc' })).keys,
      ).toEqual(['latte', 'cake', 'gone', 'oat']);
      expect(
        (await itemKeys({ sortBy: 'refundedQuantity', sortDirection: 'desc' }))
          .keys,
      ).toEqual(['latte', 'oat', 'cake', 'gone']);
      expect(
        await groupKeys('day', { sortBy: 'key', sortDirection: 'desc' }),
      ).toEqual(['2026-10-02', '2026-10-01', '2026-09-30']);
      expect(
        await groupKeys('day', { sortBy: 'net', sortDirection: 'desc' }),
      ).toEqual(['2026-10-01', '2026-09-30', '2026-10-02']);
      for (const sortBy of ['name', 'quantity', 'refundedQuantity'] as const)
        expect(
          await groupKeys('paymentMethod', { sortBy, sortDirection: 'asc' }),
        ).toEqual(['Credit', 'Cash']);
    });

    it('快速搜尋只比對顯示的名稱，不比對 key，非品項分組略過', async () => {
      expect(
        (await itemKeys({ quickFilterValue: 'gone' }, 'zh-TW')).keys,
      ).toEqual([]);
      expect(
        (await itemKeys({ quickFilterValue: '已下架' }, 'zh-TW')).keys,
      ).toEqual(['gone']);
      expect(
        await groupKeys('paymentMethod', { quickFilterValue: 'Cash' }),
      ).toEqual(await groupKeys('paymentMethod', {}));
    });
  });

  it('預購券賣出與退券不計入門市，兌換時以付費券的售價計入，隔天取消的從取消那天扣回', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('prepaid', 'Prepaid', 'prepaid', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, gift_quantity, unit_price) values
         ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 1, 100);`,
    );
    await addOrder('purchase', { sellerId: 'prepaid', subtotal: 500 });
    await addOrderItem('purchase-item', 'purchase', 'plan', '寄杯', 5, 100);
    await addRefund('purchase-refund', 'purchase', 100, '2026-10-02T03:00:00Z');
    await addOrder('cup', { sellerId: 'prepaid', subtotal: 30 });
    await addOrderItem('cup-latte', 'cup', 'latte', '拿鐵', 3, 10, [
      {
        menuItemId: 'oat',
        menuItemName: '燕麥奶',
        unitPrice: '10.00',
        modifiers: [],
      },
    ]);
    await client.exec(
      `update "order" set prepaid_plan_id = 'plan' where id = 'purchase';
       insert into prepaid_purchase (order_id, gift_quantity) values ('purchase', 1);
       insert into prepaid_ticket (id, order_id, type, status, redemption_item_id, redeemed_at) values
         ('paid-1', 'purchase', 'paid', 'redeemed', 'cup-latte', '2026-10-01T02:30:00'),
         ('paid-2', 'purchase', 'paid', 'redeemed', 'cup-latte', '2026-10-01T02:30:00'),
         ('gift', 'purchase', 'gift', 'redeemed', 'cup-latte', '2026-10-01T02:30:00');
       insert into prepaid_ticket (id, order_id, type, replaces_ticket_id, created_at) values
         ('paid-2-new', 'purchase', 'replacement', 'paid-2', '2026-10-02T02:00:00');`,
    );

    const days = await service.getSalesReport('prepaid', {
      ...range,
      groupBy: 'day',
    });
    expect(
      days.rows.map(({ key, orders, refunded, revenue }) => [
        key,
        orders,
        revenue,
        refunded,
      ]),
    ).toEqual([
      ['2026-10-01', 1, 230, 0],
      ['2026-10-02', 0, 0, 100],
    ]);

    const items = await service.getSalesReport('prepaid', {
      ...range,
      groupBy: 'menuItem',
    });
    expect(
      items.rows.map(({ key, net, revenue }) => [key, revenue, net]),
    ).toEqual([
      ['latte', 200, 100],
      ['oat', 30, 30],
    ]);
  });

  it('依品項目前所屬的菜單分類分組，找不到分類的歸為未分類', async () => {
    const { rows } = await service.getSalesReport('items', {
      ...range,
      groupBy: 'category',
    });

    expect(
      rows.map(({ key, name, orders, quantity, net }) => [
        key,
        name,
        orders,
        quantity,
        net,
      ]),
    ).toEqual([
      ['coffee', { 'zh-TW': '咖啡' }, 1, 2, 90],
      [UNCATEGORIZED_KEY, UNCATEGORIZED_NAME, 2, 2, 104],
      ['extras', { 'zh-TW': '加料' }, 1, 2, 18],
    ]);
  });

  it('名稱與分類取目錄：上架列已移除時用訂單記下的目錄品項，加購也一樣', async () => {
    await client.exec(
      `insert into catalog_section (id, owner_organization_id, name) values ('tea', 'catalog', '{"zh-TW":"茶"}');
       insert into catalog_item (id, owner_organization_id, catalog_section_id, name) values
         ('oolong', 'catalog', 'tea', '{"zh-TW":"烏龍","en":"Oolong"}'),
         ('jelly', 'catalog', 'tea', '{"zh-TW":"仙草"}');`,
    );
    await addOrder('catalog-order', { sellerId: 'catalog', subtotal: 70 });
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, catalog_item_id, menu_item_name, order_quantity, unit_price, add_ons)
       values ('catalog-line', 'catalog-order', 'removed-listing', 'oolong', '烏龍茶', 1, 70, $1)`,
      [
        JSON.stringify([
          {
            catalogItemId: 'jelly',
            menuItemId: 'removed-jelly',
            menuItemName: '仙草凍',
            unitPrice: '20.00',
          },
        ]),
      ],
    );

    const { rows: items } = await service.getSalesReport('catalog', {
      ...range,
      groupBy: 'menuItem',
    });
    expect(items.map(({ key, name, net }) => [key, name, net])).toEqual([
      ['removed-listing', { 'zh-TW': '烏龍', en: 'Oolong' }, 50],
      ['removed-jelly', { 'zh-TW': '仙草' }, 20],
    ]);

    const { rows: categories } = await service.getSalesReport('catalog', {
      ...range,
      groupBy: 'category',
    });
    expect(categories.map(({ key, name, net }) => [key, name, net])).toEqual([
      ['tea', { 'zh-TW': '茶' }, 70],
    ]);
  });

  it('套餐列只留份數，營收扣掉加購後依單點價加客製的比例分給選到的品項', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('combo', 'Combo', 'combo', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    await addOrder('combo-order', { sellerId: 'combo', subtotal: 330 });
    await addOrderItem('combo-line', 'combo-order', 'set', '套餐', 1, 330, [
      {
        comboGroupId: 'main',
        listPrice: '220.00',
        menuItemId: 'pasta',
        menuItemName: '義大利麵',
        modifiers: [],
        unitPrice: '0.00',
      },
      {
        comboGroupId: 'drink',
        listPrice: '120.00',
        menuItemId: 'mocha',
        menuItemName: '摩卡',
        modifiers: [{ priceAdjustment: '20.00' }],
        unitPrice: '50.00',
      },
      {
        menuItemId: 'cookie',
        menuItemName: '餅乾',
        modifiers: [{ priceAdjustment: '5.00' }],
        unitPrice: '25.00',
      },
    ]);

    const { rows, totals } = await service.getSalesReport('combo', {
      ...range,
      groupBy: 'menuItem',
    });

    expect(
      rows.map(({ key, quantity, revenue }) => [key, quantity, revenue]),
    ).toEqual([
      ['pasta', 1, 183.33],
      ['mocha', 1, 116.67],
      ['cookie', 1, 30],
      ['set', 1, 0],
    ]);
    expect(totals.revenue).toBe(330);
  });

  it('每行都有記錄折扣的訂單依各行折扣歸屬，有任一行沒記錄的訂單仍依小計分攤', async () => {
    const { rows, totals } = await service.getSalesReport('lines', {
      ...range,
      groupBy: 'menuItem',
    });

    expect(
      rows.map(({ key, revenue, discount }) => [key, revenue, discount]),
    ).toEqual([
      ['latte', 290, 10],
      ['cake', 120, 40],
      ['oat', 40, 0],
    ]);
    expect(totals).toMatchObject({ revenue: 450, discount: 50 });

    const { rows: categories } = await service.getSalesReport('lines', {
      ...range,
      groupBy: 'category',
    });

    expect(
      categories.map(({ key, revenue, discount }) => [key, revenue, discount]),
    ).toEqual([
      ['coffee', 290, 10],
      [UNCATEGORIZED_KEY, 120, 40],
      ['extras', 40, 0],
    ]);
  });

  it('每行都有記錄折扣的訂單，退款依各行扣掉自身折扣後的金額分攤', async () => {
    const { rows, totals } = await service.getSalesReport('refunds', {
      ...range,
      groupBy: 'menuItem',
    });

    expect(
      rows.map(({ key, revenue, discount, refunded, net }) => [
        key,
        revenue,
        discount,
        refunded,
        net,
      ]),
    ).toEqual([
      ['latte', 400, 0, 200, 200],
      ['oat', 80, 0, 40, 40],
      ['cake', 60, 60, 60, 0],
    ]);
    expect(totals).toEqual({
      orders: 2,
      revenue: 540,
      discount: 60,
      refunded: 300,
      net: 240,
    });
  });

  it.each(['day', 'menuItem'] as const)(
    '依 %s 分組時另列員工銷售，免費份數不算金額，合計照常包含員工訂單',
    async (groupBy) => {
      await client.exec(`
        delete from refund where order_id like 'staff-%';
        delete from "order" where seller_id = 'staff';
        delete from attendance_employee where organization_id = 'staff';
        delete from "user" where id = 'staff';
        delete from organization where id = 'staff';
        insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
          ('staff', 'Staff', 'staff', now(), 'TW', '桃園市', '大園區', '中正東路一段');
        insert into "user" (id, name, first_name, email) values ('staff', 'Amy', 'Amy', 'staff@example.com');
        insert into attendance_employee (id, organization_id, user_id, hired_at) values
          ('staff', 'staff', 'staff', '2026-01-01T00:00:00+08:00');
      `);
      await addOrder('guest-paid', { sellerId: 'staff', subtotal: 100 });
      await addOrder('staff-paid', { sellerId: 'staff', subtotal: 85 });
      await addOrder('staff-free', { sellerId: 'staff', subtotal: 0 });
      await addOrder('staff-unpaid', {
        orderStatus: 'OrderPaymentDue',
        sellerId: 'staff',
        subtotal: 85,
      });
      await client.query(
        `update "order" set staff_employee_id = 'staff' where id like 'staff-%'`,
      );
      await addRefund('staff-refund', 'staff-paid', 20, '2026-10-01T03:00:00Z');
      await addRefund('guest-refund', 'guest-paid', 10, '2026-10-01T03:00:00Z');

      const { staffSales, totals } = await service.getSalesReport('staff', {
        ...range,
        groupBy,
      });

      expect(totals).toEqual({
        orders: 3,
        revenue: 185,
        discount: 0,
        refunded: 30,
        net: 155,
      });
      expect(staffSales).toEqual({
        orders: 2,
        revenue: 85,
        discount: 0,
        refunded: 20,
        net: 65,
      });
    },
  );

  it('結束時間不晚於起始時間時拒絕', async () => {
    await expect(
      service.getSalesReport('org', {
        since: range.since,
        until: range.since,
        groupBy: 'day',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'rangeInvalid' },
    });
  });

  it.each([
    ['0000-01-01T00:00:00+08:00', '0000-01-02T00:00:00+08:00'],
    ['0000-01-01T08:00:00Z', '0000-01-02T00:00:00Z'],
    ['9999-12-31T00:00:00Z', '9999-12-31T23:00:00-08:00'],
  ])(
    '換成 UTC 落在西元 1～9999 年以外時拒絕（%s ～ %s）',
    async (since, until) => {
      await expect(
        service.getSalesReport('org', { since, until, groupBy: 'day' }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'rangeInvalid' },
      });
    },
  );

  it('區間超過 366 天時拒絕', async () => {
    await expect(
      service.getSalesReport('org', {
        since: '2026-01-01T00:00:00+08:00',
        until: '2027-01-03T00:00:00+08:00',
        groupBy: 'mode',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'rangeTooLong' },
    });
  });
});
