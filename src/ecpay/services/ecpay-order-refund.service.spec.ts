import { EventEmitter2 } from '@nestjs/event-emitter';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import {
  BRAND_CREDENTIALS,
  createMerchantSettings,
  createPaymentMerchants,
  STORE_CREDENTIALS,
  TEST_INVOICE_CREDENTIALS,
  testInvoiceMerchants,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import { order } from '../../db/schema/orders.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { REFUND_SETTLED_EVENT } from '../../events/refund-settled.event.js';
import type { I18nTranslations } from '../../generated/i18n.generated.js';

import { isAutoCaptureWindow } from '../utils/full-card-refund.js';
import { buildRefundPlan } from '../utils/refund-plan.js';

import { EcpayResultUnknownError } from './ecpay-do-action.service.js';
import { EcpayOrderRefundService } from './ecpay-order-refund.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

vi.mock('../utils/full-card-refund.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/full-card-refund.js')>()),
  isAutoCaptureWindow: vi.fn(() => false),
}));

const ORG = 'org';

describe('EcpayOrderRefundService.refundOrder 人工退款', () => {
  let client: PGlite;
  let service: EcpayOrderRefundService;
  const invalidInvoice = vi.fn();
  const getIssue = vi.fn();
  const inferItemDiscounts = vi.fn();
  const revokeUnearnedSpendCoupons = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EcpayOrderRefundService(
      db as unknown as DrizzleDB,
      {} as never,
      { invalidInvoice } as never,
      {} as never,
      {} as never,
      { getIssue } as never,
      {
        inferItemDiscounts,
        restore: vi.fn(),
        revokeUnearnedSpendCoupons,
      } as never,
      { restoreAll: vi.fn() } as never,
      { revokeForOrder: vi.fn() } as never,
      new EventEmitter2(),
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
      { refresh: vi.fn() } as never,
      createPaymentMerchants(db as unknown as DrizzleDB),
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    inferItemDiscounts.mockReset().mockResolvedValue(null);
    revokeUnearnedSpendCoupons.mockReset();
    await client.exec(
      'truncate refund, order_item, "order", organization cascade',
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    for (const [id, paymentMethod] of [
      ['cash', 'Cash'],
      ['twqr', 'TWQR'],
    ]) {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status)
         values ($1, '{"name":"客人"}', 'dineIn', $1, $2, $3, 100, now(), 'OrderDelivered')`,
        [id, paymentMethod, ORG],
      );
      await client.query(
        `insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
         values ($1, 'latte', '拿鐵', $2, 1, 100)`,
        [`${id}-1`, id],
      );
    }
  });

  const refundOf = (orderId: string) =>
    service.refundOrder('biru', orderId, { reasonCode: 'wrongItem' });

  it('現金的人工退款直接完成退款', async () => {
    await refundOf('cash');

    expect(
      (await client.query('select channel, status, amount from refund')).rows,
    ).toEqual([{ channel: 'manual', status: 'settled', amount: '100.00' }]);
  });

  it('全額退款把訂單轉為已退款後，才收回這筆消費發出的滿額券', async () => {
    const statuses: unknown[] = [];
    revokeUnearnedSpendCoupons.mockImplementation(
      async (tx: DrizzleDB, orderId: string) => {
        statuses.push(
          ...(await tx
            .select({ orderStatus: order.orderStatus })
            .from(order)
            .where(eq(order.id, orderId))),
        );
      },
    );

    await refundOf('cash');

    expect(statuses).toEqual([{ orderStatus: 'OrderReturned' }]);
  });

  it('全額退款收回沒有其他來店的顧客序號', async () => {
    await client.exec(
      `insert into "user" (id, name, first_name, email) values ('amy', 'amy', 'amy', 'amy@example.com') on conflict do nothing;
       update "order" set user_id = 'amy';
       insert into customer_serial (id, organization_id, serial, user_id, issued_at) values
         ('brand', null, 1, 'amy', now()), ('store', '${ORG}', 1, 'amy', now());`,
    );
    const holders = async () =>
      (
        await client.query<{ user_id: string | null }>(
          'select user_id from customer_serial',
        )
      ).rows.map(({ user_id }) => user_id);

    await refundOf('cash');
    await expect(holders()).resolves.toEqual(['amy', 'amy']);

    await refundOf('twqr');
    await expect(holders()).resolves.toEqual([null, null]);
    await client.query('delete from customer_serial');
  });

  it('門市或訂單不存在時回 404 並帶錯誤代碼', async () => {
    await expect(
      service.refundOrder('missing', 'cash', { reasonCode: 'wrongItem' }),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'organizationNotFound' },
    });
    await expect(refundOf('missing')).rejects.toMatchObject({
      status: 404,
      response: { code: 'orderNotFound' },
    });
    await expect(service.findByOrder('biru', 'missing')).rejects.toMatchObject({
      status: 404,
      response: { code: 'orderNotFound' },
    });
  });

  it('非現金的人工退款也是人工通道', async () => {
    const refunded = await refundOf('twqr');

    expect(refunded).toMatchObject({ amount: '100.00', channel: 'manual' });
  });

  it('退款列表帶操作者姓名與 email，操作者帳號刪除後為 null', async () => {
    await client.exec(
      `insert into "user" (id, name, first_name, email) values ('refunder', '小明', '小明', 'refunder@example.com') on conflict do nothing;`,
    );
    await service.refundOrder(
      'biru',
      'cash',
      { reasonCode: 'wrongItem' },
      'refunder',
    );
    await service.refundOrder(
      'biru',
      'twqr',
      { reasonCode: 'wrongItem' },
      'gone',
    );

    expect(await service.findByOrder('biru', 'cash')).toEqual([
      expect.objectContaining({
        operatorName: '小明',
        operatorEmail: 'refunder@example.com',
        operatorDeleted: false,
      }),
    ]);
    expect(await service.findByOrder('biru', 'twqr')).toEqual([
      expect.objectContaining({
        operatorName: null,
        operatorEmail: null,
        operatorDeleted: true,
      }),
    ]);
  });

  it('全額退款作廢發票時記錄退款的操作者與原因', async () => {
    await client.query(
      `insert into invoice (id, order_id, type, status, invoice_number, invoice_date, created_at, updated_at)
       values ('inv', 'cash', 'personal', 'issued', 'AB12345678', now(), now(), now())`,
    );

    await service.refundOrder(
      'biru',
      'cash',
      { reason: '客人取消', reasonCode: 'wrongItem' },
      'staff',
    );

    expect(invalidInvoice).toHaveBeenCalledWith(
      TEST_INVOICE_CREDENTIALS,
      expect.objectContaining({ Reason: '客人取消' }),
    );
    expect(
      (
        await client.query(
          `select status, voided_by, void_reason from invoice where id = 'inv'`,
        )
      ).rows,
    ).toEqual([
      { status: 'voided', voided_by: 'staff', void_reason: '客人取消' },
    ]);
  });

  it('作廢發票失敗後由排程補作廢時也記錄退款的操作者與原因', async () => {
    await client.query(
      `insert into invoice (id, order_id, type, status, invoice_number, invoice_date, created_at, updated_at)
       values ('inv', 'cash', 'personal', 'issued', 'AB12345678', now(), now(), now())`,
    );
    invalidInvoice.mockRejectedValueOnce(new Error('timeout'));

    await service.refundOrder(
      'biru',
      'cash',
      { reason: '客人取消', reasonCode: 'wrongItem' },
      'staff',
    );
    await client.query(
      `update refund set invoice_retry_at = now() - interval '1 minute'`,
    );
    getIssue.mockResolvedValue({
      IIS_Invalid_Status: '0',
      IIS_Remain_Allowance_Amt: '100',
      IIS_Sales_Amount: '100',
    });

    await service.repairInterruptedRefunds();

    expect(
      (
        await client.query(
          `select status, voided_by, void_reason from invoice where id = 'inv'`,
        )
      ).rows,
    ).toEqual([
      { status: 'voided', voided_by: 'staff', void_reason: '客人取消' },
    ]);
  });

  describe('退款時發票尚未開立', () => {
    const invoiceSettlement = async () =>
      (
        await client.query(
          'select invoice_action, invoice_error, invoice_retry_at from refund',
        )
      ).rows;

    beforeEach(async () => {
      invalidInvoice.mockReset();
      await client.query(
        `insert into invoice (id, order_id, type, status, created_at, updated_at)
         values ('inv', 'cash', 'personal', 'pending', now(), now())`,
      );
      await refundOf('cash');
      expect(await invoiceSettlement()).toEqual([
        {
          invoice_action: 'failed',
          invoice_error: expect.any(String),
          invoice_retry_at: expect.any(Date),
        },
      ]);
      await client.query(
        `update refund set invoice_retry_at = now() - interval '1 minute'`,
      );
    });

    it('全額退款後仍未開立就結案，不再重試', async () => {
      await service.repairInterruptedRefunds();

      expect(await invoiceSettlement()).toEqual([
        { invoice_action: 'none', invoice_error: null, invoice_retry_at: null },
      ]);
      expect(invalidInvoice).not.toHaveBeenCalled();
    });

    it('退款期間發票才開立完成時照常作廢', async () => {
      await client.query(
        `update invoice set status = 'issued', invoice_number = 'AB12345678', invoice_date = now()`,
      );
      getIssue.mockResolvedValue({
        IIS_Invalid_Status: '0',
        IIS_Remain_Allowance_Amt: '100',
        IIS_Sales_Amount: '100',
      });

      await service.repairInterruptedRefunds();

      expect(invalidInvoice).toHaveBeenCalledOnce();
      expect(await invoiceSettlement()).toEqual([
        {
          invoice_action: 'voided',
          invoice_error: null,
          invoice_retry_at: null,
        },
      ]);
    });

    it('仍在開立中時繼續重試', async () => {
      await client.query(`update invoice set status = 'issuing'`);

      await service.repairInterruptedRefunds();

      expect(await invoiceSettlement()).toEqual([
        expect.objectContaining({
          invoice_action: 'failed',
          invoice_retry_at: expect.any(Date),
        }),
      ]);
    });
  });

  describe('舊訂單沒有每行折扣', () => {
    beforeEach(async () => {
      await client.query(
        `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, discount, discount_code, payment_date, order_status)
         values ('coupon', '{"name":"客人"}', 'dineIn', 'coupon', 'Cash', $1, 220, 65, 'CODE', now(), 'OrderDelivered')`,
        [ORG],
      );
      await client.query(
        `insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price)
         values ('latte', 'latte', '拿鐵', 'coupon', 2, 65), ('cake', 'cake', '蛋糕', 'coupon', 1, 90)`,
      );
    });

    const previewCake = () =>
      service.previewRefund('biru', 'coupon', {
        items: [{ orderItemId: 'cake', quantity: 1 }],
      });

    it('推算得出每行折扣時照每行折扣退', async () => {
      inferItemDiscounts.mockImplementation(
        ({ items }: { items: { id: string }[] }) =>
          Promise.resolve(items.map(({ id }) => (id === 'latte' ? 65 : 0))),
      );

      await expect(previewCake()).resolves.toEqual({
        allocatedDiscount: 0,
        amount: 90,
        isFull: false,
      });
    });

    it('已經照比例退過款的舊訂單不推算，避免下一筆退超過品項原價', async () => {
      inferItemDiscounts.mockImplementation(
        ({ items }: { items: { id: string }[] }) =>
          Promise.resolve(items.map(({ id }) => (id === 'latte' ? 65 : 0))),
      );
      await client.query(
        `insert into refund (id, amount, channel, status, items, order_id, reason_code, scope)
         values ('earlier', '63', 'manual', 'settled', $1, 'coupon', 'wrongItem', 'partial')`,
        [
          JSON.stringify([
            {
              amount: '90',
              menuItemName: '蛋糕',
              orderItemId: 'cake',
              quantity: 1,
              unitPrice: '90.00',
            },
          ]),
        ],
      );

      await expect(
        service.previewRefund('biru', 'coupon', {
          items: [{ orderItemId: 'latte', quantity: 1 }],
        }),
      ).resolves.toMatchObject({ isFull: false });
      expect(inferItemDiscounts).not.toHaveBeenCalled();
    });

    it('推算不出時照原價比例分攤', async () => {
      await expect(previewCake()).resolves.toEqual({
        allocatedDiscount: 27,
        amount: 63,
        isFull: false,
      });
      expect(inferItemDiscounts).toHaveBeenCalledWith(
        expect.objectContaining({ discountCode: 'CODE', sellerId: ORG }),
      );
    });
  });
});

describe('EcpayOrderRefundService 折讓品項', () => {
  const buildAllowanceItems = (
    plan: ReturnType<typeof buildRefundPlan>,
  ): { ItemAmount: number; ItemCount: number; ItemPrice: number }[] =>
    (
      EcpayOrderRefundService.prototype as unknown as {
        buildAllowanceItems: (
          plan: ReturnType<typeof buildRefundPlan>,
        ) => { ItemAmount: number; ItemCount: number; ItemPrice: number }[];
      }
    ).buildAllowanceItems(plan);

  const refundInSteps = (
    order: Parameters<typeof buildRefundPlan>[0],
    steps: ({ orderItemId: string; quantity: number }[] | undefined)[],
  ) => {
    const previous: {
      amount: string;
      items: ReturnType<typeof buildRefundPlan>['items'];
    }[] = [];
    return steps.map((requested) => {
      const plan = buildRefundPlan(order, previous, requested);
      previous.push({ amount: String(plan.amount), items: plan.items });
      return plan;
    });
  };

  const expectBalanced = (plans: ReturnType<typeof buildRefundPlan>[]) => {
    for (const plan of plans) {
      const items = buildAllowanceItems(plan);
      expect(items.reduce((sum, item) => sum + item.ItemAmount, 0)).toBe(
        plan.amount,
      );
      for (const item of items) {
        expect(Number.isInteger(item.ItemAmount)).toBe(true);
        expect(
          Math.abs(item.ItemPrice * item.ItemCount - item.ItemAmount),
        ).toBeLessThanOrEqual(1);
      }
    }
  };

  const integerOrder = {
    items: [
      {
        discount: null,
        id: 'a',
        menuItemName: 'A',
        orderQuantity: 3,
        unitPrice: '120.00',
      },
      {
        discount: null,
        id: 'b',
        menuItemName: 'B',
        orderQuantity: 2,
        unitPrice: '76.00',
      },
      {
        discount: null,
        id: 'c',
        menuItemName: 'C',
        orderQuantity: 1,
        unitPrice: '333.00',
      },
    ],
    total: '700.00',
  };

  it('整數單價的折讓內容維持不變', () => {
    const plans = refundInSteps(integerOrder, [
      [{ orderItemId: 'a', quantity: 2 }],
      [{ orderItemId: 'b', quantity: 1 }],
      undefined,
    ]);

    expect(
      JSON.stringify(
        plans.map((plan) => [plan.amount, buildAllowanceItems(plan)]),
      ),
    ).toBe(
      '[[199,[{"ItemAmount":240,"ItemCount":2,"ItemName":"A","ItemPrice":120,"ItemSeq":1,"ItemWord":"份"},{"ItemAmount":-41,"ItemCount":1,"ItemName":"折扣","ItemPrice":-41,"ItemSeq":2,"ItemWord":"份"}]],[63,[{"ItemAmount":76,"ItemCount":1,"ItemName":"B","ItemPrice":76,"ItemSeq":1,"ItemWord":"份"},{"ItemAmount":-13,"ItemCount":1,"ItemName":"折扣","ItemPrice":-13,"ItemSeq":2,"ItemWord":"份"}]],[438,[{"ItemAmount":120,"ItemCount":1,"ItemName":"A","ItemPrice":120,"ItemSeq":1,"ItemWord":"份"},{"ItemAmount":76,"ItemCount":1,"ItemName":"B","ItemPrice":76,"ItemSeq":2,"ItemWord":"份"},{"ItemAmount":333,"ItemCount":1,"ItemName":"C","ItemPrice":333,"ItemSeq":3,"ItemWord":"份"},{"ItemAmount":-91,"ItemCount":1,"ItemName":"折扣","ItemPrice":-91,"ItemSeq":4,"ItemWord":"份"}]]]',
    );
  });

  it('全額退款的品項金額是發票品項金額取整，折扣跟著發票', () => {
    const [plan] = refundInSteps(
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 15,
            unitPrice: '4.10',
          },
        ],
        total: '61.00',
      },
      [undefined],
    );

    expect(buildAllowanceItems(plan).map((item) => item.ItemAmount)).toEqual([
      62, -1,
    ]);
  });

  it.each([
    [
      '小數單價全額退款',
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 3,
            unitPrice: '33.33',
          },
        ],
        total: '100.00',
      },
      [undefined],
    ],
    [
      '每項都捨去時全額退款',
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 1,
            unitPrice: '10.40',
          },
          {
            discount: null,
            id: 'b',
            menuItemName: 'B',
            orderQuantity: 1,
            unitPrice: '10.40',
          },
        ],
        total: '21.00',
      },
      [undefined],
    ],
    [
      '每項都捨去時分次退款',
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 1,
            unitPrice: '10.40',
          },
          {
            discount: null,
            id: 'b',
            menuItemName: 'B',
            orderQuantity: 1,
            unitPrice: '10.40',
          },
        ],
        total: '21.00',
      },
      [[{ orderItemId: 'a', quantity: 1 }], undefined],
    ],
    [
      '浮點誤差會捨錯的單價',
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 15,
            unitPrice: '4.10',
          },
        ],
        total: '61.00',
      },
      [[{ orderItemId: 'a', quantity: 5 }], undefined],
    ],
    [
      '只折部分品項的優惠券分次退款',
      {
        items: [
          {
            discount: '0.00',
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 1,
            unitPrice: '100.00',
          },
          {
            discount: '50.00',
            id: 'b',
            menuItemName: 'B',
            orderQuantity: 3,
            unitPrice: '33.33',
          },
        ],
        total: '150.00',
      },
      [
        [{ orderItemId: 'b', quantity: 1 }],
        [{ orderItemId: 'a', quantity: 1 }],
        undefined,
      ],
    ],
    [
      '小數單價加優惠券折扣分次退款',
      {
        items: [
          {
            discount: null,
            id: 'a',
            menuItemName: 'A',
            orderQuantity: 3,
            unitPrice: '33.33',
          },
          {
            discount: null,
            id: 'b',
            menuItemName: 'B',
            orderQuantity: 2,
            unitPrice: '12.50',
          },
        ],
        total: '105.00',
      },
      [
        [{ orderItemId: 'a', quantity: 2 }],
        [{ orderItemId: 'b', quantity: 1 }],
        undefined,
      ],
    ],
  ] as const)('%s的折讓品項加總等於折讓金額', (_, order, steps) => {
    const plans = refundInSteps(
      order as never,
      steps as unknown as (
        { orderItemId: string; quantity: number }[] | undefined
      )[],
    );

    expectBalanced(plans);
    expect(plans.reduce((sum, plan) => sum + plan.amount, 0)).toBe(
      Number(order.total),
    );
  });
});

describe('EcpayOrderRefundService 綠界退款', () => {
  let client: PGlite;
  let service: EcpayOrderRefundService;
  const settled = vi.fn();
  const execute = vi.fn();
  const queryCreditDetail = vi.fn();
  const getIssue = vi.fn();
  const revokeForOrder = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const eventEmitter = new EventEmitter2();
    eventEmitter.on(REFUND_SETTLED_EVENT, settled);
    service = new EcpayOrderRefundService(
      db as unknown as DrizzleDB,
      { isAvailable: true, execute } as never,
      {} as never,
      {} as never,
      { isAvailable: () => true, queryCreditDetail } as never,
      { getIssue } as never,
      {
        inferItemDiscounts: vi.fn(),
        restore: vi.fn(),
        revokeUnearnedSpendCoupons: vi.fn(),
      } as never,
      { restoreAll: vi.fn() } as never,
      { revokeForOrder } as never,
      eventEmitter,
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
      { refresh: vi.fn() } as never,
      createPaymentMerchants(db as unknown as DrizzleDB),
      testInvoiceMerchants,
      {} as never,
      {} as never,
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    settled.mockReset();
    vi.mocked(isAutoCaptureWindow).mockReturnValue(false);
    execute.mockReset().mockResolvedValue({ RtnCode: '1', RtnMsg: '成功' });
    queryCreditDetail.mockReset().mockResolvedValue(detail('已關帳', '100'));
    getIssue.mockReset();
    revokeForOrder.mockReset();
    await client.exec('truncate refund, order_item, "order" cascade');
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status, merchant_trade_no, trade_no, authorization_no)
       values ('card', '{"name":"客人"}', 'pickup', 'card', 'Credit', $1, 100, now(), 'OrderProcessing', 'm1', 't1', 'a1')`,
      [ORG],
    );
    await client.query(
      `insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price, discount)
       values ('card-1', 'latte', '拿鐵', 'card', 1, 100, 0)`,
    );
  });

  const refundCard = () =>
    service.refundOrder('biru', 'card', { reasonCode: 'storeClosed' });

  const detail = (
    status: string,
    clsamt: string,
    closeData: { amount: string; status: string }[] | null = null,
  ) => ({
    RtnValue: { amount: '100', close_data: closeData, clsamt, status },
  });

  const actions = () => execute.mock.calls.map(([action]: unknown[]) => action);

  const refundStatuses = async () =>
    (await client.query<{ status: string }>('select status from refund')).rows;

  const expireAmbiguousWindow = () =>
    client.exec(
      `update refund set created_at = now() - interval '31 minutes', updated_at = now() - interval '31 minutes'`,
    );

  it('綠界回覆中斷的退款，待補正確認退刷後才發出一次，再補正也不重發', async () => {
    execute.mockRejectedValue(
      new EcpayResultUnknownError(new Error('timeout')),
    );

    await expect(refundCard()).rejects.toMatchObject({
      response: { code: 'resultUnknown' },
    });
    expect(settled).not.toHaveBeenCalled();

    await expireAmbiguousWindow();
    queryCreditDetail.mockResolvedValue(detail('已關帳', '0'));

    await service.repairInterruptedRefunds();
    await service.repairInterruptedRefunds();

    expect(settled).toHaveBeenCalledExactlyOnceWith({
      orderId: 'card',
      organizationId: ORG,
      reasonCode: 'storeClosed',
      refundId: expect.any(String),
    });
    expect((await client.query(`select status from refund`)).rows).toEqual([
      { status: 'settled' },
    ]);
  });

  it('部分退款退刷成功但沒記下結果時保留待對帳，重試不會再退一次', async () => {
    await client.exec(`
      update order_item set unit_price = 50;
      insert into order_item (id, menu_item_id, menu_item_name, order_id, order_quantity, unit_price, discount)
        values ('card-2', 'cookie', '餅乾', 'card', 1, 50, 0);
      create function fail_refund_update() returns trigger language plpgsql as
        $$ begin raise exception 'connection lost'; end $$;
      create trigger fail_refund_update before update on refund
        for each row execute function fail_refund_update();
    `);
    const refundLatte = () =>
      service.refundOrder('biru', 'card', {
        items: [{ orderItemId: 'card-1', quantity: 1 }],
        reasonCode: 'wrongItem',
      });

    await expect(refundLatte()).rejects.toMatchObject({
      response: { code: 'resultUnknown' },
    });
    await client.exec('drop function fail_refund_update cascade');
    expect(await refundStatuses()).toEqual([{ status: 'pending' }]);

    await expect(refundLatte()).rejects.toThrow();
    expect(execute).toHaveBeenCalledOnce();

    await expireAmbiguousWindow();
    queryCreditDetail.mockResolvedValue(
      detail('已關帳', '50', [
        { amount: '100', status: '已關帳' },
        { amount: '-50', status: '已關帳' },
      ]),
    );
    await service.repairInterruptedRefunds();
    expect(await refundStatuses()).toEqual([{ status: 'settled' }]);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('綠界拒絕或對帳確認未退刷的退款不發出', async () => {
    execute.mockRejectedValueOnce(new Error('declined'));
    await expect(refundCard()).rejects.toThrow();

    execute.mockRejectedValueOnce(
      new EcpayResultUnknownError(new Error('timeout')),
    );
    await expect(refundCard()).rejects.toThrow();
    await expireAmbiguousWindow();
    await service.repairInterruptedRefunds();

    expect(settled).not.toHaveBeenCalled();
    expect((await client.query(`select id from refund`)).rows).toEqual([]);
  });

  it.each([
    ['已關帳', '100', ['R']],
    ['已授權', '0', ['N']],
    ['要關帳', '100', ['E', 'N']],
  ])('全額退款在%s時照綠界狀態送出', async (status, clsamt, expected) => {
    queryCreditDetail.mockResolvedValue(detail(status, clsamt));

    await expect(refundCard()).resolves.toMatchObject({ status: 'settled' });

    expect(actions()).toEqual(expected);
    expect(execute).toHaveBeenLastCalledWith(
      expected.at(-1),
      { amount: 100, merchantTradeNo: 'm1', tradeNo: 't1' },
      BRAND_CREDENTIALS,
    );
    expect(settled).toHaveBeenCalledOnce();
  });

  it('已在綠界後台退刷的訂單直接完成退款，不再送出', async () => {
    queryCreditDetail.mockResolvedValue(detail('已取消', '0'));

    await expect(refundCard()).resolves.toMatchObject({ status: 'settled' });

    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    [
      '查詢失敗',
      () => queryCreditDetail.mockRejectedValue(new Error('timeout')),
    ],
    ['查無明細', () => queryCreditDetail.mockResolvedValue({ RtnValue: null })],
    [
      '沒有授權單號',
      () => client.exec(`update "order" set authorization_no = null`),
    ],
  ])('%s時照舊以退刷送出', async (_, arrange) => {
    await arrange();

    await refundCard();

    expect(actions()).toEqual(['R']);
  });

  describe('以門市自己的特店收的款', () => {
    const attempt = () =>
      client.query(
        `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, merchant_id) values ('m1', 'card', 'embedded', $1)`,
        [STORE_CREDENTIALS.merchantId],
      );

    afterEach(() => vi.unstubAllEnvs());

    it('以同一個特店查關帳狀態與退刷，門市已移除那個特店也一樣', async () => {
      vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
      vi.stubEnv(
        'FIELD_ENCRYPTION_KEYS',
        `v2:${Buffer.alloc(32, 2).toString('base64')}`,
      );
      const settings = createMerchantSettings(
        drizzle(client, { schema }) as unknown as DrizzleDB,
      );
      await settings.setMerchant(ORG, 'payment', STORE_CREDENTIALS);
      await settings.removeMerchant(ORG, 'payment');
      await attempt();

      await refundCard();

      expect(queryCreditDetail).toHaveBeenCalledWith(
        expect.anything(),
        STORE_CREDENTIALS,
      );
      expect(execute).toHaveBeenCalledExactlyOnceWith(
        'R',
        expect.anything(),
        STORE_CREDENTIALS,
      );
    });
  });

  it('查不了關帳狀態的退款再多，也不佔掉其他退款的查證額度', async () => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, payment_date, order_status, merchant_trade_no, trade_no)
       select 'blind-' || n, '{"name":"客人"}', 'pickup', 'blind-' || n, 'Credit', $1, 100, now(), 'OrderProcessing', 'blind-' || n, 't-' || n from generate_series(1, 20) n`,
      [ORG],
    );
    await client.exec(
      `insert into refund (id, order_id, amount, channel, status, scope, reason_code, created_at)
       select id, id, 100, 'ecpay', 'pending', 'full', 'storeClosed', now() - interval '2 hours' from "order" where id like 'blind-%'`,
    );
    execute.mockRejectedValue(
      new EcpayResultUnknownError(new Error('timeout')),
    );
    await expect(refundCard()).rejects.toThrow();
    await client.exec(
      `update refund set created_at = now() - interval '31 minutes' where order_id = 'card'`,
    );
    queryCreditDetail.mockResolvedValue(detail('已關帳', '0'));

    await service.repairInterruptedRefunds();

    expect(
      (await client.query(`select status from refund where order_id = 'card'`))
        .rows,
    ).toEqual([{ status: 'settled' }]);
  });

  it('部分退款不查狀態，直接退刷', async () => {
    await client.exec(
      `update order_item set order_quantity = 2, unit_price = 50`,
    );

    await service.refundOrder('biru', 'card', {
      items: [{ orderItemId: 'card-1', quantity: 1 }],
      reasonCode: 'wrongItem',
    });

    expect(queryCreditDetail).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      'R',
      expect.objectContaining({ amount: 50 }),
      BRAND_CREDENTIALS,
    );
  });

  it('多次部分退款以累計退款比例收回點數', async () => {
    await client.exec(
      `update order_item set order_quantity = 4, unit_price = 25`,
    );

    for (let count = 0; count < 3; count += 1)
      await service.refundOrder('biru', 'card', {
        items: [{ orderItemId: 'card-1', quantity: 1 }],
        reasonCode: 'wrongItem',
      });

    expect(
      revokeForOrder.mock.calls.map(
        ([, options]: unknown[]) =>
          (options as { refundedRatio: number }).refundedRatio,
      ),
    ).toEqual([0.25, 0.5, 0.75]);
  });

  it('先送出的退款較晚確認時，只累計已完成的退款', async () => {
    await client.exec(
      `update order_item set order_quantity = 4, unit_price = 25`,
    );
    const refundOne = () =>
      service.refundOrder('biru', 'card', {
        items: [{ orderItemId: 'card-1', quantity: 1 }],
        reasonCode: 'wrongItem',
      });
    execute.mockRejectedValueOnce(
      new EcpayResultUnknownError(new Error('timeout')),
    );
    await expect(refundOne()).rejects.toThrow();
    await client.exec(`
      insert into refund (id, order_id, amount, scope, channel, status, reason_code, items, updated_at)
      values ('later', 'card', 25, 'partial', 'ecpay', 'refunded', 'wrongItem', '[]', now() - interval '16 minutes');
    `);
    await expireAmbiguousWindow();
    queryCreditDetail.mockResolvedValue(detail('已關帳', '50'));

    await service.repairInterruptedRefunds();

    expect(
      revokeForOrder.mock.calls
        .map(
          ([, options]: unknown[]) =>
            (options as { refundedRatio: number }).refundedRatio,
        )
        .sort(),
    ).toEqual([0.25, 0.5]);
  });

  it('全額退款後才完成的部分退款，視為整張訂單已退', async () => {
    await client.exec(`
      update "order" set order_status = 'OrderReturned' where id = 'card';
      insert into refund (id, order_id, amount, scope, channel, status, reason_code, items, updated_at)
      values ('late', 'card', 25, 'partial', 'ecpay', 'refunded', 'wrongItem', '[]', now() - interval '16 minutes');
    `);

    await service.repairInterruptedRefunds();

    expect(revokeForOrder).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ orderBecomesTerminal: true }),
    );
  });

  it('綠界自動關帳時段不送出也不留下退款紀錄', async () => {
    vi.mocked(isAutoCaptureWindow).mockReturnValue(true);

    await expect(refundCard()).rejects.toMatchObject({
      response: { code: 'autoCaptureInProgress' },
    });

    expect(execute).not.toHaveBeenCalled();
    expect(await refundStatuses()).toEqual([]);
  });

  it('取消關帳後放棄失敗時保留待對帳，由排程接著放棄', async () => {
    queryCreditDetail.mockResolvedValue(detail('要關帳', '100'));
    execute
      .mockResolvedValueOnce({ RtnCode: '1', RtnMsg: '成功' })
      .mockRejectedValueOnce(new Error('declined'));

    await expect(refundCard()).rejects.toMatchObject({
      response: { code: 'resultUnknown' },
    });
    expect(await refundStatuses()).toEqual([{ status: 'pending' }]);

    await expireAmbiguousWindow();
    queryCreditDetail.mockResolvedValue(
      detail('已授權', '0', [{ amount: '100', status: '操作取消' }]),
    );
    vi.mocked(isAutoCaptureWindow).mockReturnValue(true);
    await service.repairInterruptedRefunds();
    expect(actions()).toEqual(['E', 'N']);

    vi.mocked(isAutoCaptureWindow).mockReturnValue(false);
    await service.repairInterruptedRefunds();

    expect(actions()).toEqual(['E', 'N', 'N']);
    expect(await refundStatuses()).toEqual([{ status: 'settled' }]);
    expect(settled).toHaveBeenCalledOnce();
  });

  it.each([
    ['已授權', '0'],
    ['要關帳', '100'],
  ])('對帳時仍是%s代表沒退成，移除紀錄讓店員重退', async (status, clsamt) => {
    execute.mockRejectedValueOnce(
      new EcpayResultUnknownError(new Error('timeout')),
    );
    await expect(refundCard()).rejects.toThrow();
    await expireAmbiguousWindow();
    queryCreditDetail.mockResolvedValue(detail(status, clsamt));

    await service.repairInterruptedRefunds();

    expect(await refundStatuses()).toEqual([]);
    expect(actions()).toHaveLength(1);
  });

  it('租約被補正接手並完成的退款，原本那次不再完成也不再發出', async () => {
    await client.exec(`
      insert into invoice (id, order_id, type, status, invoice_number, invoice_date, created_at, updated_at)
      values ('inv', 'card', 'personal', 'issued', 'AB12345678', now(), now(), now());
      insert into refund (id, order_id, amount, scope, channel, status, reason_code, items, updated_at)
      values ('r', 'card', 100, 'full', 'ecpay', 'settling', 'storeClosed', '[]', now() - interval '16 minutes');
    `);
    getIssue.mockImplementation(async () => {
      await client.exec(`update refund set status = 'settled' where id = 'r'`);

      return { IIS_Invalid_Status: '1' };
    });

    await service.repairInterruptedRefunds();

    expect(getIssue).toHaveBeenCalledOnce();
    expect(revokeForOrder).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    expect(
      (await client.query(`select order_status from "order"`)).rows,
    ).toEqual([{ order_status: 'OrderProcessing' }]);
  });
});
