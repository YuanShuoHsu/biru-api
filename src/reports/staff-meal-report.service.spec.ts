import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';
import PDFDocument from 'pdfkit';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { StaffMealReportService } from './staff-meal-report.service.js';
import { StaffMealRosterPdfService } from './staff-meal-roster-pdf.service.js';

const i18n = {
  t: (key: string, { args, lang }: { args?: object; lang: string }) => {
    const [namespace, ...path] = key.split('.');
    const text = path.reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      JSON.parse(
        readFileSync(
          new URL(`../i18n/${lang}/${namespace}.json`, import.meta.url),
          'utf8',
        ),
      ),
    ) as string;

    return Object.entries(args ?? {}).reduce(
      (result, [name, value]) => result.replace(`{${name}}`, String(value)),
      text,
    );
  },
} as unknown as I18nService<I18nTranslations>;

const OAT = {
  modifierGroupId: 'milk',
  modifierGroupName: '奶類',
  modifierId: 'oat',
  modifierName: '燕麥奶',
};

describe('員工伙食報表與就食名單', () => {
  let client: PGlite;
  let service: StaffMealReportService;
  let pdf: StaffMealRosterPdfService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    service = new StaffMealReportService(db);
    pdf = new StaffMealRosterPdfService(db, i18n, service);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', '別店', 'other', now(), 'TW', '桃園市', '大園區', '中正東路二段');
       insert into "user" (id, name, first_name, email) values
         ('amy', 'Amy', 'Amy', 'amy@example.com'),
         ('ben', 'Ben', 'Ben', 'ben@example.com');
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('amy', 'org', 'amy', '2026-01-01T00:00:00+08:00'),
         ('ben', 'org', 'ben', '2026-01-01T00:00:00+08:00'),
         ('amy-other', 'other', 'amy', '2026-01-01T00:00:00+08:00');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values
         ('pasta', '{"zh-TW":"義大利麵"}'),
         ('latte', '{"zh-TW":"拿鐵"}'),
         ('soup', '{"zh-TW":"湯"}');
       insert into menu_item (id, menu_id, catalog_item_id) values
         ('pasta', 'menu', 'pasta'),
         ('latte', 'menu', 'latte'),
         ('soup', 'menu', 'soup');
       insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"奶類"}');
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}');
       insert into modifier (id, menu_id, catalog_modifier_id) values ('oat-row', 'menu', 'oat');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code) values
         ('noodle', 'org', '{"zh-TW":"麵"}', 'GRM', 1000, 1000, 'GRM'),
         ('stock', 'org', '{"zh-TW":"高湯"}', 'GRM', null, null, null);
       insert into recipe (id, organization_id, menu_item_id, modifier_id, name, recipe_yield) values
         ('pasta', 'org', 'pasta', null, '{"zh-TW":"義大利麵"}', 1),
         ('latte', 'org', 'latte', null, '{"zh-TW":"拿鐵"}', 1),
         ('soup', 'org', 'soup', null, '{"zh-TW":"湯"}', 1),
         ('oat', 'org', null, 'oat-row', '{"zh-TW":"燕麥奶"}', 1),
         ('cup', 'org', null, null, '{"zh-TW":"熱飲杯"}', 1);
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('pasta', 'pasta', 'noodle', 100),
         ('latte', 'latte', 'noodle', 20),
         ('soup', 'soup', 'stock', 100),
         ('oat', 'oat', 'noodle', 10),
         ('cup', 'cup', 'noodle', 3);
       insert into takeaway_packaging (id, organization_id, serving_temperature, cup_size, cup_seal, recipe_id) values
         ('cup', 'org', 'Hot', '12oz', 'lid', 'cup');`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate refund, "order" cascade');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const serve = async (
    id: string,
    {
      addOns = null,
      benefit = 'meal',
      cupSeal = null,
      employee = 'amy',
      item = 'pasta',
      modifiers = null,
      quantity = 1,
      seller = 'org',
      signedAt = '2026-10-05T12:00:00+08:00',
      status = 'OrderDelivered',
      temperature = null,
    }: {
      addOns?: object[] | null;
      benefit?: 'drink' | 'meal';
      cupSeal?: string | null;
      employee?: string;
      item?: string;
      modifiers?: object[] | null;
      quantity?: number;
      seller?: string;
      signedAt?: string;
      status?: string;
      temperature?: string | null;
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal)
       values ($1, '{"name":"Amy"}', 'counter', $1, $2, 'Cash', $3, 0)`,
      [id, status, seller],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, staff_benefit, staff_benefit_unit_price, modifiers, add_ons, serving_temperature_level, cup_seal)
       values ($1, $1, $2, $2, $3, 0, $4, 100, $5, $6, $7, $8), ($1 || '-paid', $1, 'pasta', 'pasta', 1, 240, null, null, null, null, null, null)`,
      [
        id,
        item,
        quantity,
        benefit,
        modifiers && JSON.stringify(modifiers),
        addOns && JSON.stringify(addOns),
        temperature,
        cupSeal,
      ],
    );
    await client.query(
      `insert into staff_meal_signature (order_id, employee_id, content_hash, signed_at) values ($1, $2, 'hash', $3)`,
      [id, employee, signedAt],
    );
  };
  const refundOf = (id: string, scope: 'full' | 'partial', quantity: number) =>
    client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items) values ($1, $1, 0, $2, 'manual', 'settled', $3)`,
      [id, scope, JSON.stringify([{ orderItemId: id, quantity }])],
    );
  const reportOf = (month = '2026-10') =>
    service.getStaffMealReport('org', { month });

  it('每位員工一列，依台灣時間的點餐月份加總免費份數與食譜成本', async () => {
    await serve('meal-1');
    await serve('drink', { benefit: 'drink', item: 'latte', quantity: 2 });
    await serve('ben', { employee: 'ben' });
    await serve('first-minute', { signedAt: '2026-10-01T00:00:00+08:00' });
    await serve('september', { signedAt: '2026-09-30T23:59:59+08:00' });
    await serve('november', { signedAt: '2026-11-01T00:00:00+08:00' });
    await serve('elsewhere', { employee: 'amy-other', seller: 'other' });

    await expect(reportOf()).resolves.toEqual({
      month: '2026-10',
      monthlyLimit: 3000,
      rows: [
        {
          employeeId: 'amy',
          employeeName: 'Amy',
          meals: 2,
          drinks: 2,
          cost: 240,
          unpricedServings: 0,
          nonDeductible: 0,
        },
        {
          employeeId: 'ben',
          employeeName: 'Ben',
          meals: 1,
          drinks: 0,
          cost: 100,
          unpricedServings: 0,
          nonDeductible: 0,
        },
      ],
      total: 2,
      totals: {
        meals: 3,
        drinks: 2,
        cost: 340,
        unpricedServings: 0,
        nonDeductible: 0,
      },
    });
  });

  it('取消、未付款、全額退款的訂單與退掉的份數不列入', async () => {
    await serve('cancelled', { status: 'OrderCancelled' });
    await serve('unpaid', { status: 'OrderPaymentDue' });
    await serve('returned', { status: 'OrderReturned' });
    await serve('refunded');
    await refundOf('refunded', 'full', 1);
    await serve('all-returned');
    await refundOf('all-returned', 'partial', 1);
    await serve('partly', { quantity: 2 });
    await refundOf('partly', 'partial', 1);

    await expect(reportOf()).resolves.toMatchObject({
      total: 1,
      totals: { meals: 1, cost: 100 },
    });
  });

  it('成本含包材和不加價的客製，不含員工自己付費的加價與加購', async () => {
    await serve('free-oat', {
      benefit: 'drink',
      cupSeal: 'lid',
      item: 'latte',
      modifiers: [{ ...OAT, priceAdjustment: null }],
      temperature: 'Hot',
    });
    await serve('paid-oat', {
      addOns: [
        {
          menuItemId: 'pasta',
          menuItemName: '義大利麵',
          unitPrice: '100',
          modifiers: [],
        },
      ],
      benefit: 'drink',
      item: 'latte',
      modifiers: [{ ...OAT, priceAdjustment: '20.00' }],
    });

    const servings = await service.servingsOf('org', '2026-10');

    expect(servings.map(({ cost }) => cost)).toEqual([33, 20]);
  });

  it('食材沒定價時不猜成本，列出未計入的份數', async () => {
    await serve('soup', { item: 'soup', quantity: 2 });
    await serve('meal');

    await expect(reportOf()).resolves.toMatchObject({
      totals: { meals: 3, cost: 100, unpricedServings: 2 },
    });
  });

  it('每人每月超過 3,000 元的部分標成不可列為費用，不拿其他員工的額度抵', async () => {
    await serve('amy', { quantity: 31 });
    await serve('ben', { employee: 'ben', quantity: 30 });

    await expect(reportOf()).resolves.toMatchObject({
      rows: [
        { cost: 3100, nonDeductible: 100 },
        { cost: 3000, nonDeductible: 0 },
      ],
      totals: { cost: 6100, nonDeductible: 100 },
    });
  });

  const recordText = () => {
    const original = PDFDocument.prototype.text;
    const drawn: string[] = [];
    vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
      this: PDFKit.PDFDocument,
      text: string,
      ...rest: unknown[]
    ) {
      drawn.push(text);
      return original.call(this, text, ...rest);
    } as never);
    return drawn;
  };

  it('PDF 每位員工一列加簽名欄，後面附每次點餐的電子簽章時間', async () => {
    await serve('amy', { quantity: 31 });
    await serve('soup', { employee: 'ben', item: 'soup' });
    const drawn = recordText();

    const buffer = await pdf.render('org', '2026-10', 'zh-TW');

    expect(buffer.toString('latin1').startsWith('%PDF-')).toBe(true);
    expect(drawn).toEqual(
      expect.arrayContaining([
        '碧露',
        '2026年10月 員工就食名單',
        '簽名',
        'Amy',
        '31',
        '$3,100',
        '不可列為費用 $100',
        '1 份未計成本',
        '點餐明細',
        'pasta',
        '—',
      ]),
    );
    expect(drawn.join('')).toContain('2026年10月5日');
  });

  it('沒有免費餐的月份印出說明', async () => {
    const drawn = recordText();

    await pdf.render('org', '2026-10', 'zh-TW');

    expect(drawn).toContain('這個月沒有免費員工餐或飲料。');
    expect(drawn).not.toContain('簽名');
  });
});
