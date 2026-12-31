import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import { StaffBenefitsService } from '../attendance/staff-benefits.service.js';
import { platformMidnight } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import { PointsService } from '../points/points.service.js';

import type { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderFiringService } from './order-firing.service.js';
import { OrderPricingService } from './order-pricing.service.js';
import { issueOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';

const ORG = 'org';
const SLUG = 'biru';
const QR_SECRET = 'qr-secret';
const HOUR_MS = 60 * 60 * 1000;
const SIGNER = { ipAddress: '203.0.113.7' };

describe('員工用免費額度點餐', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let orders: OrdersService;
  const onPaid = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    const events = new EventEmitter2();
    events.on(ORDER_PAID_EVENT, onPaid);
    const pricing = new OrderPricingService(db);
    const prepEstimate = new PrepEstimateService(db);
    orders = new OrdersService(
      db,
      new CouponsService(db, pricing),
      {
        consume: () =>
          Promise.resolve({ lowStock: [], offerStockChanged: false }),
        lockHeldStock: () => Promise.resolve(),
      } as never,
      pricing,
      new OrderQrService(db),
      events,
      {
        refresh: () => Promise.resolve(),
        resetDailyLimits: () => Promise.resolve(0),
      } as never,
      prepEstimate,
      new PointsService(
        db,
        {} as never,
        { upgrade: () => Promise.resolve() } as never,
      ),
      new OrderFiringService(db, events, prepEstimate),
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('${ORG}', '碧露', '${SLUG}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '24/7');
       insert into organization_qr_secret (organization_id, secret) values ('${ORG}', '${QR_SECRET}');
       insert into menu (id, organization_id, name) values ('menu', '${ORG}', '{"zh-TW":"菜單"}');
       insert into catalog_section (id, name, staff_benefit, parent_catalog_section_id) values
         ('meals', '{"zh-TW":"餐點"}', 'meal', null),
         ('pasta', '{"zh-TW":"義大利麵"}', null, 'meals'),
         ('drinks', '{"zh-TW":"飲品"}', 'drink', null),
         ('desserts', '{"zh-TW":"甜點"}', null, null);
       insert into catalog_item (id, name, catalog_section_id) values
         ('carbonara', '{"zh-TW":"卡邦尼"}', 'pasta'),
         ('latte', '{"zh-TW":"拿鐵"}', 'drinks'),
         ('tea', '{"zh-TW":"紅茶"}', 'drinks'),
         ('cookie', '{"zh-TW":"餅乾"}', 'desserts');
       insert into catalog_modifier_group (id, display_name) values
         ('extras', '{"zh-TW":"加料"}');
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, price_adjustment, customer_provided_cup) values
         ('oat', 'extras', '{"zh-TW":"燕麥奶"}', 20, false),
         ('own-cup', 'extras', '{"zh-TW":"自備杯"}', 0, true);
       insert into catalog_item_modifier_group (id, catalog_item_id, catalog_modifier_group_id) values
         ('latte-extras', 'latte', 'extras');
       insert into menu_item (id, menu_id, catalog_item_id) select id, 'menu', id from catalog_item;
       insert into offer (id, menu_item_id, price, created_at) values
         ('carbonara-offer', 'carbonara', 240, now()),
         ('latte-offer', 'latte', 100, now()),
         ('tea-offer', 'tea', 60, now()),
         ('cookie-offer', 'cookie', 50, now());
       insert into "user" (id, name, first_name, email, lang) values
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    onPaid.mockReset();
    await client.exec(
      `truncate "order", attendance_employee, organization_invoice_setting cascade`,
    );
  });

  const employ = async ({
    agreed = true,
    clockedIn = true,
    hours = 8,
    taxId = '12345675' as string | null,
  } = {}) => {
    const startsAt = new Date(platformMidnight(Date.now()) + HOUR_MS);
    await client.query(
      `insert into organization_invoice_setting (organization_id, tax_id) values ($1, $2)`,
      [ORG, taxId],
    );
    await client.query(
      `insert into attendance_employee (id, organization_id, user_id, hired_at, meal_signature_agreed_at)
       values ('emp', $1, 'amy', '2026-01-01T00:00:00+08:00', $2)`,
      [ORG, agreed ? '2026-01-01T00:00:00+08:00' : null],
    );
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at)
       values ('shift', $1, 'emp', $2, $3)`,
      [
        ORG,
        startsAt.toISOString(),
        new Date(startsAt.getTime() + hours * HOUR_MS).toISOString(),
      ],
    );
    if (clockedIn)
      await client.query(
        `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
         values ('in', $1, 'emp', 'shift', 'clockIn', $2, 25, 121, 5, '203.0.113.7', 'in')`,
        [ORG, startsAt.toISOString()],
      );
  };

  const item = (
    menuItemId: string,
    quantity = 1,
    modifiers: string[] = [],
  ) => ({
    addOns: [],
    menuItemId,
    modifiers: (modifiers.length ? { extras: modifiers } : {}) as Record<
      string,
      string[]
    >,
    quantity,
  });

  const quote = (
    items: ReturnType<typeof item>[],
    canSignMeals = true,
    extra: { mode?: 'counter' | 'pickup'; pickupTime?: string } = {},
  ) =>
    orders.quote(
      SLUG,
      { items, mode: 'counter', ...extra },
      'amy',
      null,
      canSignMeals,
    );

  const placeOrder = (items: ReturnType<typeof item>[], signer = SIGNER) =>
    orders.createOrder(
      SLUG,
      {
        customer: { name: 'Amy', telephone: '+886912345678' },
        invoice: { type: 'personal' },
        items,
        mode: 'counter',
        payment: 'Cash',
      } as unknown as CreateOrderDto,
      'amy',
      'zh-TW',
      null,
      issueOrderQrSession(ORG, QR_SECRET, 'counter', null).value,
      undefined,
      null,
      signer,
    );

  const rowsOf = async (query: string) => (await client.query(query)).rows;

  const itemRows = () =>
    rowsOf(
      `select menu_item_id as item, order_quantity as quantity, unit_price as price, staff_benefit as benefit, staff_benefit_unit_price as covered
       from order_item order by staff_benefit nulls last, menu_item_id`,
    );

  const invoiceRows = () =>
    rowsOf(
      `select type, status, customer_identifier as buyer, customer_name as name, deemed_sale_amount as amount
       from invoice order by deemed_sale_amount nulls first`,
    );

  it('一份員工餐與兩杯飲料免費，視為銷售的發票照時價以門市為買受人', async () => {
    await employ();
    const items = [item('carbonara'), item('latte', 2)];

    expect(await quote(items)).toMatchObject({
      items: [
        { amount: '0.00', staffMealDiscount: '240.00', unitPrice: '240.00' },
        { amount: '0.00', staffMealDiscount: '200.00', unitPrice: '100.00' },
      ],
      staffDiscount: '0.00',
      staffMealBlockedBy: null,
      total: '0.00',
    });

    const created = await placeOrder(items);

    expect(created).toMatchObject({
      invoice: null,
      orderStatus: 'OrderProcessing',
      total: '0.00',
    });
    expect(await itemRows()).toEqual([
      {
        item: 'carbonara',
        quantity: 1,
        price: '0.00',
        benefit: 'meal',
        covered: '240.00',
      },
      {
        item: 'latte',
        quantity: 2,
        price: '0.00',
        benefit: 'drink',
        covered: '100.00',
      },
    ]);
    expect(await invoiceRows()).toEqual([
      {
        type: 'company',
        status: 'pending',
        buyer: '12345675',
        name: '碧露',
        amount: '440.00',
      },
    ]);
    expect(onPaid).toHaveBeenCalledExactlyOnceWith({ orderId: created.id });
    expect(
      await rowsOf(
        `select order_id, employee_id, ip_address, length(content_hash) as hash from staff_meal_signature`,
      ),
    ).toEqual([
      {
        order_id: created.id,
        employee_id: 'emp',
        ip_address: SIGNER.ipAddress,
        hash: 64,
      },
    ]);
  });

  it('加價、超出額度與不適用的品項照 85 折，客人發票與視為銷售發票分開', async () => {
    await employ({ hours: 4 });
    const items = [item('tea'), item('latte', 2, ['oat']), item('cookie')];

    // 先抵最貴的一杯：拿鐵 100；要付燕麥奶 20 + 拿鐵 120 + 紅茶 60 + 餅乾 50
    expect(await quote(items)).toMatchObject({
      items: [
        { amount: '60.00', staffMealDiscount: '0.00' },
        { amount: '140.00', staffMealDiscount: '100.00' },
        { amount: '50.00', staffMealDiscount: '0.00' },
      ],
      staffDiscount: '38.00',
      subtotal: '250.00',
      total: '212.00',
    });

    const created = await placeOrder(items);

    expect(created).toMatchObject({
      invoice: { type: 'personal' },
      orderStatus: 'OrderPaymentDue',
      total: '212.00',
    });
    expect(await invoiceRows()).toMatchObject([
      { type: 'personal', amount: null },
      { type: 'company', amount: '100.00' },
    ]);
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('自備杯的免費飲料不會折成負數，時價是客人實付的價格', async () => {
    await employ();

    expect(await quote([item('latte', 1, ['own-cup'])])).toMatchObject({
      items: [{ amount: '0.00', staffMealDiscount: '95.00' }],
      total: '0.00',
    });
  });

  it('當天用過的份數不能再用，退掉或取消後可以', async () => {
    await employ({ hours: 4 });
    const first = await placeOrder([item('latte')]);

    expect(await quote([item('tea')])).toMatchObject({
      staffDiscount: '9.00',
      total: '51.00',
    });

    await client.query(
      `update "order" set order_status = 'OrderReturned' where id = $1`,
      [first.id],
    );
    expect(await quote([item('tea')])).toMatchObject({ total: '0.00' });

    await client.query(
      `update "order" set order_status = 'OrderProcessing' where id = $1`,
      [first.id],
    );
    await client.query(
      `insert into refund (id, order_id, amount, scope, channel, status, items)
       select 'refund', $1, 0, 'partial', 'manual', 'settled', jsonb_build_array(jsonb_build_object('orderItemId', id, 'quantity', 1))
       from order_item where order_id = $1`,
      [first.id],
    );
    expect(await quote([item('tea')])).toMatchObject({ total: '0.00' });
  });

  it.each(['holiday', 'restDay', 'regularLeave'])(
    '%s 的班和平日的班有一樣的額度',
    async (dayKind) => {
      await employ();
      await client.query('update attendance_shift set day_kind = $1', [
        dayKind,
      ]);

      expect(
        await quote([item('carbonara'), item('latte', 2), item('cookie', 2)]),
      ).toMatchObject({ staffDiscount: '15.00', total: '85.00' });
    },
  );

  it('用掉員工餐後班次縮短成沒有員工餐，不影響還沒用的飲料', async () => {
    await employ();
    await placeOrder([item('carbonara')]);
    await client.exec(
      `update attendance_shift set ends_at = starts_at + interval '4 hours'`,
    );

    await expect(placeOrder([item('latte')])).resolves.toMatchObject({
      total: '0.00',
    });
  });

  it('兩張訂單同時送出時只有一張用得到額度', async () => {
    await employ({ hours: 4 });

    const results = await Promise.allSettled([
      placeOrder([item('latte')]),
      placeOrder([item('latte')]),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { response: { code: 'staffBenefitUsed' } },
    });
    expect(await rowsOf('select count(*)::int from "order"')).toEqual([
      { count: 1 },
    ]);
  });

  it.each([
    ['門市沒填統編', { taxId: null }, true, null],
    ['還沒打卡', { clockedIn: false }, true, null],
    ['沒同意電子簽署', { agreed: false }, true, 'mealSignatureRequired'],
    ['不是兩步驟驗證登入', {}, false, 'twoFactorRequired'],
  ])('%s時照員工折扣算', async (_, employment, canSign, staffMealBlockedBy) => {
    await employ(employment);

    expect(await quote([item('latte')], canSign)).toMatchObject({
      items: [{ amount: '100.00', staffMealDiscount: '0.00' }],
      staffDiscount: '15.00',
      staffMealBlockedBy,
      total: '85.00',
    });
  });

  it('沒有品項可以免費時不提示要同意電子簽署', async () => {
    await employ({ agreed: false });

    expect(await quote([item('cookie')])).toMatchObject({
      staffMealBlockedBy: null,
    });
  });

  it('預約隔天取餐不能用今天的額度', async () => {
    await employ();
    const at = (hours: number) =>
      new Date(platformMidnight(Date.now()) + hours * HOUR_MS).toISOString();
    const pickup = (pickupTime: string) =>
      quote([item('latte')], true, { mode: 'pickup', pickupTime });

    expect(await pickup(at(23))).toMatchObject({ total: '0.00' });
    expect(await pickup(at(24))).toMatchObject({ total: '85.00' });
  });

  it('員工同意後能用免費額度，撤回後不能；兩次都留下異動紀錄', async () => {
    await employ({ agreed: false });
    const benefits = new StaffBenefitsService(db);
    const actor: AttendanceActor = {
      organizationId: ORG,
      role: 'member',
      userId: 'amy',
    };

    const agreed = await benefits.setMealSignature(actor, true);
    expect(agreed.mealSignatureAgreedAt).toBeInstanceOf(Date);
    expect(await quote([item('latte')])).toMatchObject({ total: '0.00' });
    await expect(benefits.setMealSignature(actor, true)).resolves.toEqual(
      agreed,
    );

    await expect(
      benefits.setMealSignature(actor, false),
    ).resolves.toMatchObject({ mealSignatureAgreedAt: null });
    expect(await quote([item('latte')])).toMatchObject({ total: '85.00' });
    expect(
      await rowsOf(
        `select count(*)::int from attendance_audit where resource_id = 'emp' and action = 'employee.update'`,
      ),
    ).toEqual([{ count: 2 }]);
  });
});
