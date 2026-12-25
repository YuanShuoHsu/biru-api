import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';
import { readFileSync } from 'node:fs';
import { from, lastValueFrom } from 'rxjs';

import { createPGlite } from '../../test/pglite.js';
import { AuditInterceptor } from '../common/interceptors/audit.interceptor.js';
import { auditLog } from '../db/schema/audit.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { MailsService } from '../mails/mails.service.js';

import type { PurchaseOrderQueryDto } from './dto/purchase-order.dto.js';
import { PurchaseOrderPdfService } from './purchase-order-pdf.service.js';
import { PurchaseOrdersController } from './purchase-orders.controller.js';
import {
  PurchaseOrdersService,
  suggestedPackages,
} from './purchase-orders.service.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { SuppliersService } from './suppliers.service.js';

const ORG = 'org';
const OTHER_ORG = 'other';

const i18n = {
  t: (key: string, { lang, args }: { lang: string; args?: object }) => {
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

const configService = {
  getOrThrow: () => 'zh-TW',
} as unknown as ConfigService;

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const exception = error as HttpException;
    return {
      code: (exception.getResponse() as { code: string }).code,
      status: exception.getStatus(),
    };
  }

  throw new Error('expected a rejection');
};

describe('採購單', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: PurchaseOrdersService;
  const sendPurchaseOrder = vi.fn<MailsService['sendPurchaseOrder']>();

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new PurchaseOrdersService(
      db,
      configService,
      { sendPurchaseOrder } as unknown as MailsService,
      new PurchaseOrderPdfService(i18n),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendPurchaseOrder.mockReset().mockResolvedValue();
    await client.exec('truncate "user", organization cascade');
    for (const id of [ORG, OTHER_ORG])
      await client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${id}', '${id}', '${id}', now(), 'TW', '桃園市', '大園區', '中正東路一段');
         insert into supplier (id, organization_id, name) values ('${id}-farm', '${id}', '牧場');`,
      );
    await client.exec(
      `insert into "user" (id, name, first_name, email, lang) values ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW');
       insert into supplier (id, organization_id, name) values ('mill', '${ORG}', '麵粉廠');
       insert into recipe (id, organization_id, name) values ('syrup-recipe', '${ORG}', '{"zh-TW":"糖漿"}');
       insert into ingredient (id, organization_id, supplier_id, name, unit_code, eligible_quantity, eligible_quantity_unit_code, price, recipe_id, unlimited_stock) values
         ('milk', '${ORG}', '${ORG}-farm', '{"zh-TW":"牛奶"}', 'MLT', 2, 'LTR', 200, null, false),
         ('cream', '${ORG}', '${ORG}-farm', '{"zh-TW":"鮮奶油"}', 'MLT', 1, 'LTR', null, null, false),
         ('butter', '${ORG}', '${ORG}-farm', '{"zh-TW":"奶油"}', 'GRM', null, null, null, null, false),
         ('water', '${ORG}', '${ORG}-farm', '{"zh-TW":"水"}', 'MLT', 1, 'LTR', 10, null, true),
         ('syrup', '${ORG}', null, '{"zh-TW":"糖漿"}', 'MLT', null, null, null, 'syrup-recipe', false),
         ('flour', '${ORG}', 'mill', '{"zh-TW":"麵粉"}', 'GRM', 1, 'KGM', 50, null, false),
         ('other-milk', '${OTHER_ORG}', '${OTHER_ORG}-farm', '{"zh-TW":"牛奶"}', 'MLT', 2, 'LTR', 200, null, false);`,
    );
  });

  const draft = () =>
    service.create(
      ORG,
      {
        supplierId: `${ORG}-farm`,
        note: '週五前送達',
        items: [
          { ingredientId: 'milk', quantity: '3' },
          { ingredientId: 'cream', quantity: '1.5' },
        ],
      },
      'staff',
    );

  const setStatus = (id: string, status: string) =>
    client.exec(
      `update purchase_order set status = '${status}' where id = '${id}'`,
    );

  it('建立草稿時單價取食材目前的包裝價格，未定價的品項讓合計為 null', async () => {
    const order = await draft();

    expect(order).toMatchObject({
      createdBy: 'staff',
      createdByEmail: 'staff@example.com',
      createdByName: 'Staff',
      note: '週五前送達',
      organizationId: ORG,
      priceCurrency: 'TWD',
      source: 'manual',
      status: 'draft',
      submittedAt: null,
      supplierId: `${ORG}-farm`,
      supplierName: '牧場',
      totalPrice: null,
    });
    expect(
      order.items.map(({ ingredientId, quantity, unitPrice, unitCode }) => ({
        ingredientId,
        quantity,
        unitCode,
        unitPrice,
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          ingredientId: 'milk',
          quantity: '3.000',
          unitCode: 'MLT',
          unitPrice: '200.00',
        },
        {
          ingredientId: 'cream',
          quantity: '1.500',
          unitCode: 'MLT',
          unitPrice: null,
        },
      ]),
    );

    await client.exec(`update ingredient set price = 80 where id = 'cream'`);
    const repriced = await service.update(ORG, order.id, {
      items: [
        { ingredientId: 'milk', quantity: '3' },
        { ingredientId: 'cream', quantity: '1.5' },
      ],
    });
    expect(repriced.totalPrice).toBe('720.00');

    await client.exec(`update ingredient set price = 999 where id = 'milk'`);
    expect((await service.findOne(ORG, order.id)).totalPrice).toBe('720.00');
  });

  it.each([
    ['other-milk', 'ingredientNotFound', 404],
    ['flour', 'purchaseOrderIngredientNotSupplied', 400],
    ['syrup', 'purchaseOrderSourcedIngredient', 400],
    ['water', 'purchaseOrderUnlimitedStock', 400],
    ['butter', 'purchaseOrderPackageMissing', 400],
  ])('拒絕食材 %s：%s', async (ingredientId, code, status) => {
    expect(
      await failureOf(
        service.create(
          ORG,
          {
            supplierId: `${ORG}-farm`,
            items: [{ ingredientId, quantity: '1' }],
          },
          'staff',
        ),
      ),
    ).toEqual({ code, status });
    expect((await client.query('select id from purchase_order')).rows).toEqual(
      [],
    );
  });

  it('其他門市的供應商與採購單都查不到', async () => {
    expect(
      await failureOf(
        service.create(
          ORG,
          {
            supplierId: `${OTHER_ORG}-farm`,
            items: [{ ingredientId: 'milk', quantity: '1' }],
          },
          'staff',
        ),
      ),
    ).toEqual({ code: 'supplierNotFound', status: 404 });

    const order = await draft();
    for (const attempt of [
      service.findOne(OTHER_ORG, order.id),
      service.update(OTHER_ORG, order.id, { note: 'x' }),
      service.transition(OTHER_ORG, order.id, 'submit'),
      service.remove(OTHER_ORG, order.id),
    ])
      expect(await failureOf(attempt)).toEqual({
        code: 'purchaseOrderNotFound',
        status: 404,
      });
  });

  it('明細保存建單當時的包裝規格與單價，之後改食材不影響', async () => {
    const order = await draft();
    await client.exec(
      `update ingredient set eligible_quantity = 1, eligible_quantity_unit_code = 'MLT', price = 999 where id = 'milk'`,
    );

    const milk = (await service.findOne(ORG, order.id)).items.find(
      ({ ingredientId }) => ingredientId === 'milk',
    );

    expect(milk).toMatchObject({
      packageQuantity: '2.000',
      packageUnitCode: 'LTR',
      unitPrice: '200.00',
    });
  });

  it('明細另外帶食材目前的供應商、包裝規格與報價，供點收使用', async () => {
    const order = await draft();
    await client.exec(
      `update ingredient set supplier_id = 'mill', eligible_quantity = 1, eligible_quantity_unit_code = 'MLT', price = 999 where id = 'milk';
       update ingredient set eligible_quantity = null, eligible_quantity_unit_code = null where id = 'cream';`,
    );

    const { items } = await service.findOne(ORG, order.id);
    const itemOf = (id: string) =>
      items.find(({ ingredientId }) => ingredientId === id);

    expect(itemOf('milk')).toMatchObject({
      ingredientSupplierId: 'mill',
      ingredientPrice: '999.00',
      ingredientPackageQuantity: '1.000',
      ingredientPackageUnitCode: 'MLT',
    });
    expect(itemOf('cream')).toMatchObject({
      ingredientSupplierId: `${ORG}-farm`,
      ingredientPrice: null,
      ingredientPackageQuantity: null,
      ingredientPackageUnitCode: null,
    });
  });

  it('供應商已刪除的草稿不能送出', async () => {
    const order = await draft();
    await client.exec(`delete from supplier where id = '${ORG}-farm'`);

    expect(
      await failureOf(service.transition(ORG, order.id, 'submit')),
    ).toEqual({ code: 'purchaseOrderSupplierMissing', status: 409 });
  });

  it('品項全被刪除的草稿不能送出', async () => {
    const order = await draft();
    await client.exec(`delete from ingredient where id in ('milk', 'cream')`);

    expect(
      await failureOf(service.transition(ORG, order.id, 'submit')),
    ).toEqual({ code: 'purchaseOrderItemsMissing', status: 409 });
  });

  it('送出時食材已改由別家供應就拒絕，草稿維持不變', async () => {
    const order = await draft();
    await client.exec(
      `update ingredient set supplier_id = 'mill' where id = 'cream'`,
    );

    expect(
      await failureOf(service.transition(ORG, order.id, 'submit')),
    ).toEqual({ code: 'purchaseOrderIngredientNotSupplied', status: 400 });
    expect(await service.findOne(ORG, order.id)).toMatchObject({
      status: 'draft',
      submittedAt: null,
    });
  });

  it('修改草稿時整份替換明細，沒列到的品項移除', async () => {
    const order = await draft();

    const updated = await service.update(ORG, order.id, {
      note: null,
      items: [{ ingredientId: 'milk', quantity: '5' }],
    });

    expect(updated.note).toBeNull();
    expect(
      updated.items.map(({ ingredientId, quantity }) => ({
        ingredientId,
        quantity,
      })),
    ).toEqual([{ ingredientId: 'milk', quantity: '5.000' }]);
  });

  it('帶 expectedUpdatedAt 時，與目前的 updatedAt 相同才修改', async () => {
    const order = await draft();

    const updated = await service.update(ORG, order.id, {
      expectedUpdatedAt: order.updatedAt.toISOString(),
      note: '改備註',
    });

    expect(updated.note).toBe('改備註');
  });

  it('expectedUpdatedAt 過期時回 409，明細與備註都不變', async () => {
    const order = await draft();
    await client.exec(
      `update purchase_order set note = '別人改過', updated_at = updated_at + interval '1 second' where id = '${order.id}'`,
    );

    expect(
      await failureOf(
        service.update(ORG, order.id, {
          expectedUpdatedAt: order.updatedAt.toISOString(),
          items: [{ ingredientId: 'milk', quantity: '5' }],
          note: '我的修改',
        }),
      ),
    ).toEqual({ code: 'purchaseOrderModified', status: 409 });

    const current = await service.findOne(ORG, order.id);
    expect(current.note).toBe('別人改過');
    expect(
      current.items.map(({ ingredientId }) => ingredientId).sort(),
    ).toEqual(['cream', 'milk']);
  });

  it('送出時帶的 expectedUpdatedAt 過期就回 409，不寄信也維持草稿', async () => {
    const order = await draft();
    await client.exec(
      `update supplier set email = 'farm@example.com' where id = '${ORG}-farm';
       update purchase_order set updated_at = updated_at + interval '1 second' where id = '${order.id}'`,
    );
    sendPurchaseOrder.mockClear();

    expect(
      await failureOf(
        service.transition(
          ORG,
          order.id,
          'submit',
          order.updatedAt.toISOString(),
        ),
      ),
    ).toEqual({ code: 'purchaseOrderModified', status: 409 });
    expect(sendPurchaseOrder).not.toHaveBeenCalled();

    const current = await service.findOne(ORG, order.id);
    expect(current.status).toBe('draft');

    const submitted = await service.transition(
      ORG,
      order.id,
      'submit',
      current.updatedAt.toISOString(),
    );
    expect(submitted.status).toBe('submitted');
  });

  it('送出蓋上送出時間，之後不能再修改、送出或刪除', async () => {
    const order = await draft();

    const submitted = await service.transition(ORG, order.id, 'submit');
    expect(submitted.status).toBe('submitted');
    expect(submitted.submittedAt).toBeInstanceOf(Date);

    expect(
      await failureOf(service.update(ORG, order.id, { note: 'x' })),
    ).toEqual({ code: 'purchaseOrderNotDraft', status: 409 });
    expect(
      await failureOf(service.transition(ORG, order.id, 'submit')),
    ).toEqual({ code: 'purchaseOrderStatusConflict', status: 409 });
    expect(await failureOf(service.remove(ORG, order.id))).toEqual({
      code: 'purchaseOrderNotDraft',
      status: 409,
    });

    expect((await service.transition(ORG, order.id, 'cancel')).status).toBe(
      'cancelled',
    );
  });

  it('供應商沒有 email 時送出不寄信', async () => {
    const order = await draft();

    await service.transition(ORG, order.id, 'submit');

    expect(sendPurchaseOrder).not.toHaveBeenCalled();
  });

  it('供應商有 email 時送出寄出附 PDF 的採購單，用預設語系', async () => {
    const order = await draft();
    await client.exec(
      `update supplier set email = 'farm@example.com' where id = '${ORG}-farm'`,
    );

    const submitted = await service.transition(ORG, order.id, 'submit');

    expect(submitted.status).toBe('submitted');
    expect(sendPurchaseOrder).toHaveBeenCalledExactlyOnceWith({
      email: 'farm@example.com',
      filename: `purchase-order-${order.id}.pdf`,
      lang: 'zh-TW',
      note: '週五前送達',
      organizationName: ORG,
      pdf: expect.any(Buffer),
      supplierName: '牧場',
    });
    const [{ pdf }] = sendPurchaseOrder.mock.calls[0];
    expect(pdf.toString('latin1').startsWith('%PDF-1.4\n')).toBe(true);
  });

  it('寄信失敗時回 502，採購單維持草稿可以重送', async () => {
    const order = await draft();
    await client.exec(
      `update supplier set email = 'farm@example.com' where id = '${ORG}-farm'`,
    );
    sendPurchaseOrder.mockRejectedValueOnce(new Error('smtp down'));
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    expect(
      await failureOf(service.transition(ORG, order.id, 'submit')),
    ).toEqual({ code: 'purchaseOrderEmailFailed', status: 502 });
    expect(logged).toHaveBeenCalledWith(new Error('smtp down'));
    logged.mockRestore();
    expect(await service.findOne(ORG, order.id)).toMatchObject({
      status: 'draft',
      submittedAt: null,
    });

    expect((await service.transition(ORG, order.id, 'submit')).status).toBe(
      'submitted',
    );
  });

  it('任何狀態的採購單都能下載 PDF，其他門市的查不到', async () => {
    const order = await draft();

    for (const status of ['draft', 'cancelled']) {
      await setStatus(order.id, status);
      const pdf = await service.pdf(ORG, order.id, 'en');
      expect(pdf.toString('latin1').startsWith('%PDF-1.4\n')).toBe(true);
    }
    expect(await failureOf(service.pdf(OTHER_ORG, order.id, 'en'))).toEqual({
      code: 'purchaseOrderNotFound',
      status: 404,
    });
  });

  it('草稿可以直接取消', async () => {
    const order = await draft();

    const cancelled = await service.transition(ORG, order.id, 'cancel');

    expect(cancelled).toMatchObject({ status: 'cancelled', submittedAt: null });
  });

  it.each(['partiallyReceived', 'received', 'cancelled'])(
    '%s 的採購單不能送出或取消',
    async (status) => {
      const order = await draft();
      await setStatus(order.id, status);

      for (const action of ['submit', 'cancel'] as const)
        expect(
          await failureOf(service.transition(ORG, order.id, action)),
        ).toEqual({ code: 'purchaseOrderStatusConflict', status: 409 });
    },
  );

  it('只有部分到貨的採購單可以手動結案', async () => {
    const order = await draft();

    for (const status of ['draft', 'submitted', 'received', 'cancelled']) {
      await setStatus(order.id, status);
      expect(
        await failureOf(service.transition(ORG, order.id, 'close')),
      ).toEqual({ code: 'purchaseOrderStatusConflict', status: 409 });
    }

    await setStatus(order.id, 'partiallyReceived');
    const closed = await service.transition(ORG, order.id, 'close');

    expect(closed.status).toBe('received');
    expect(closed.unorderedItems).toEqual([]);
    expect(
      closed.items.map(({ receivedQuantity }) => receivedQuantity),
    ).toEqual(['0.000', '0.000']);
  });

  it('只能刪除草稿，連同明細一起刪', async () => {
    const order = await draft();

    await service.remove(ORG, order.id);

    expect(await failureOf(service.findOne(ORG, order.id))).toEqual({
      code: 'purchaseOrderNotFound',
      status: 404,
    });
    expect(
      (await client.query('select id from purchase_order_item')).rows,
    ).toEqual([]);
  });

  it('列表依供應商與狀態篩選，新的在前並帶品項數', async () => {
    const first = await draft();
    const second = await draft();
    await service.transition(ORG, second.id, 'submit');
    await service.create(
      ORG,
      { supplierId: 'mill', items: [{ ingredientId: 'flour', quantity: '2' }] },
      'staff',
    );

    const farm = await service.findAll(ORG, { supplierId: `${ORG}-farm` });
    expect(farm.total).toBe(2);
    expect(farm.data.map(({ id, itemCount }) => ({ id, itemCount }))).toEqual([
      { id: second.id, itemCount: 2 },
      { id: first.id, itemCount: 2 },
    ]);

    const drafts = await service.findAll(ORG, { status: 'draft' });
    expect(drafts.total).toBe(2);
    expect(drafts.data.map(({ status }) => status)).toEqual(['draft', 'draft']);
    expect((await service.findAll(OTHER_ORG)).total).toBe(0);
  });

  describe('列表的搜尋、排序與欄位篩選', () => {
    beforeEach(async () => {
      await client.exec(
        `insert into "user" (id, name, first_name, email, lang) values ('boss', 'Boss', 'Boss', 'boss@biru.test', 'zh-TW');
         insert into purchase_order (id, organization_id, supplier_id, created_by, source, status, note, submitted_at, created_at) values
           ('a', '${ORG}', '${ORG}-farm', 'staff', 'manual', 'submitted', '週五前送達', '2026-12-03 01:00', '2026-12-01 01:00'),
           ('b', '${ORG}', 'mill', 'boss', 'manual', 'received', null, '2026-12-02 01:00', '2026-12-02 01:00'),
           ('c', '${ORG}', null, null, 'auto', 'draft', '100%', null, '2026-12-03 01:00'),
           ('d', '${ORG}', '${ORG}-farm', 'staff', 'manual', 'draft', null, null, '2026-12-03 01:00'),
           ('other', '${OTHER_ORG}', '${OTHER_ORG}-farm', 'staff', 'manual', 'draft', '週五前送達', null, '2026-12-01 01:00');
         insert into purchase_order_item (id, purchase_order_id, ingredient_id, quantity, eligible_quantity, eligible_quantity_unit_code, unit_price) values
           ('a-milk', 'a', 'milk', 1, 2, 'LTR', 900),
           ('b-flour', 'b', 'flour', 20, 1, 'KGM', 50),
           ('b-milk', 'b', 'milk', 1, 2, 'LTR', 200),
           ('d-milk', 'd', 'milk', 1, 2, 'LTR', 200),
           ('d-cream', 'd', 'cream', 1, 1, 'LTR', null),
           ('d-flour', 'd', 'flour', 1, 1, 'KGM', 50);`,
      );
    });

    const list = async (query: PurchaseOrderQueryDto) => {
      const { data, total } = await service.findAll(ORG, query);

      return { ids: data.map(({ id }) => id).join(''), total };
    };

    it.each([
      [{}, 'dcba'],
      [{ quickFilterValue: '牧場' }, 'da'],
      [{ quickFilterValue: '週五' }, 'a'],
      [{ quickFilterValue: 'boss' }, 'b'],
      [{ quickFilterValue: 'STAFF@example' }, 'da'],
      [{ quickFilterValue: '%' }, 'c'],
      [{ quickFilterValue: '2026/12/02 09:00' }, 'b'],
      [{ quickFilterValue: '2026/12/03 09:00' }, 'dca'],
      [{ quickFilterValue: '2026/12/01 09:00' }, 'a'],
      [{ quickFilterValue: '草稿', quickFilterEnums: ['status:draft'] }, 'dc'],
      [
        {
          quickFilterValue: '麵粉',
          quickFilterEnums: ['status:submitted'],
        },
        'ba',
      ],
      [{ status: 'draft', supplierId: `${ORG}-farm` }, 'd'],
      [{ status: 'draft', quickFilterValue: '牧場' }, 'd'],
    ] satisfies [PurchaseOrderQueryDto, string][])(
      '搜尋 %o',
      async (query, ids) => {
        expect(await list(query)).toEqual({ ids, total: ids.length });
      },
    );

    it.each([
      ['status', 'cdab', 'badc'],
      ['supplierName', 'adbc', 'bdac'],
      ['itemCount', 'cabd', 'dbac'],
      ['totalPrice', 'abcd', 'badc'],
      ['submittedAt', 'bacd', 'abdc'],
      ['createdByEmail', 'badc', 'dabc'],
      ['note', 'cabd', 'acdb'],
      ['createdAt', 'abcd', 'dcba'],
    ] satisfies [PurchaseOrderQueryDto['sortBy'], string, string][])(
      '依 %s 排序，null 不論方向都在最後，同值再依建立時間與 id',
      async (sortBy, asc, desc) => {
        expect(await list({ sortBy, sortDirection: 'asc' })).toEqual({
          ids: asc,
          total: 4,
        });
        expect(await list({ sortBy, sortDirection: 'desc' })).toEqual({
          ids: desc,
          total: 4,
        });
      },
    );

    it.each([
      ['status', 'is', 'draft', 'dc'],
      ['status', 'not', 'draft', 'ba'],
      ['status', 'isAnyOf', 'submitted,received', 'ba'],
      ['supplierName', 'contains', '牧', 'da'],
      ['supplierName', 'isEmpty', undefined, 'c'],
      ['createdByEmail', 'startsWith', 'staff', 'da'],
      ['note', 'isNotEmpty', undefined, 'ca'],
      ['itemCount', '>=', '2', 'db'],
      ['totalPrice', '>', '900', 'b'],
      ['totalPrice', 'isEmpty', undefined, 'dc'],
      ['submittedAt', 'is', '2026-12-02', 'b'],
      ['createdAt', 'onOrAfter', '2026-12-03', 'dc'],
    ] satisfies [
      PurchaseOrderQueryDto['filterField'],
      PurchaseOrderQueryDto['filterOperator'],
      string | undefined,
      string,
    ][])(
      '篩選 %s %s %s',
      async (filterField, filterOperator, filterValue, ids) => {
        expect(
          await list({ filterField, filterOperator, filterValue }),
        ).toEqual({ ids, total: ids.length });
      },
    );

    it('分頁時 total 仍是篩選後的總數', async () => {
      expect(
        await list({ limit: 1, offset: 1, quickFilterValue: '牧場' }),
      ).toEqual({ ids: 'a', total: 2 });
    });
  });

  it('修改草稿記在採購單的異動紀錄，明細的增刪改一併記錄', async () => {
    const order = await draft();
    const dto = {
      note: '改成週六',
      items: [{ ingredientId: 'milk', quantity: '4' }],
    };
    const request = {
      body: dto,
      method: 'PATCH',
      organizationId: ORG,
      params: { organizationSlug: ORG, purchaseOrderId: order.id },
      user: { id: 'staff', name: 'Staff', email: 'staff@example.com' },
    };
    const handler: unknown = Reflect.get(
      PurchaseOrdersController.prototype,
      'update',
    );
    const context = {
      getClass: () => PurchaseOrdersController,
      getHandler: () => handler,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () => from(service.update(ORG, order.id, dto)),
    };

    await lastValueFrom(
      new AuditInterceptor(new Reflector(), db).intercept(context, next),
    );

    await vi.waitFor(async () => {
      const rows = await db.select().from(auditLog);
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: 'update',
            resource: 'purchaseOrder',
            resourceId: order.id,
            changes: expect.objectContaining({
              note: { before: '週五前送達', after: '改成週六' },
            }),
          }),
          expect.objectContaining({
            action: 'update',
            resource: 'purchaseOrder',
            resourceId: order.id,
            changes: expect.objectContaining({
              ingredientId: { after: 'milk' },
              quantity: { before: '3.000', after: '4.000' },
            }),
          }),
          expect.objectContaining({
            action: 'update',
            resource: 'purchaseOrder',
            resourceId: order.id,
            changes: expect.objectContaining({
              ingredientId: { before: 'cream', after: null },
            }),
          }),
        ]),
      );
    });
  });

  it('供應商可以存取 email 與叫貨到送達的天數', async () => {
    const suppliers = new SuppliersService(
      db,
      new IngredientPriceHistoryService(db),
    );

    const created = await suppliers.create(ORG, {
      name: '果園',
      email: 'order@orchard.example',
      leadDays: 2,
    });
    expect(created).toMatchObject({
      email: 'order@orchard.example',
      leadDays: 2,
    });

    const updated = await suppliers.update(created.id, {
      email: null,
      leadDays: 0,
    });
    expect(updated).toMatchObject({ email: null, leadDays: 0 });
    expect(await suppliers.findOne(created.id)).toMatchObject({
      email: null,
      leadDays: 0,
    });
  });
  describe('每日自動產生草稿', () => {
    const lowStock = (id: string, level: number, threshold: number) =>
      client.exec(
        `update ingredient set inventory_level = ${level}, low_stock_threshold = ${threshold} where id = '${id}'`,
      );

    const draftsOf = async (organizationId: string) => {
      const { data } = await service.findAll(organizationId, {
        status: 'draft',
      });
      return Promise.all(
        data.map(({ id }) => service.findOne(organizationId, id)),
      );
    };

    it('建議包數＝近 28 天日均用量 ×（送達天數 + 1）− 庫存，無條件進位且至少 1 包', () => {
      expect(
        suggestedPackages({
          dailyUsage: 1000,
          leadDays: 2,
          inventoryLevel: 500,
          packageBaseQuantity: 2000,
        }),
      ).toBe(2);
      expect(
        suggestedPackages({
          dailyUsage: 1500,
          leadDays: null,
          inventoryLevel: -300,
          packageBaseQuantity: 2000,
        }),
      ).toBe(2);
      expect(
        suggestedPackages({
          dailyUsage: 0,
          leadDays: 3,
          inventoryLevel: 100,
          packageBaseQuantity: 1000,
        }),
      ).toBe(1);
    });

    it('依門市與供應商替低庫存食材各開一張草稿，用量只算昨天以前 28 天的生產原料與報廢扣量', async () => {
      await client.exec(
        `update supplier set lead_days = 2 where id = '${ORG}-farm';
         insert into inventory_transaction (id, ingredient_id, organization_id, quantity, waste_reason, created_at) values
           ('spilled', 'milk', '${ORG}', -28000, 'spilled', now() - interval '2 days');
         insert into inventory_transaction (id, ingredient_id, organization_id, quantity, production_batch_id, created_at) values
           ('batch', 'milk', '${ORG}', -28000, 'b1', now() - interval '3 days'),
           ('batch-yield', 'milk', '${ORG}', 5000, 'b2', now() - interval '3 days'),
           ('old-batch', 'milk', '${ORG}', -28000, 'b3', now() - interval '40 days');
         insert into inventory_transaction (id, ingredient_id, organization_id, quantity, waste_reason) values
           ('today', 'milk', '${ORG}', -1000000, 'spilled');
         insert into inventory_transaction (id, ingredient_id, organization_id, quantity, created_at) values
           ('count', 'milk', '${ORG}', 50000, now() - interval '2 days');`,
      );
      for (const id of ['milk', 'flour', 'other-milk', 'butter', 'water'])
        await lowStock(id, 500, 1000);

      expect(await service.generateDrafts()).toBe(3);

      const drafts = await draftsOf(ORG);
      expect(
        drafts
          .map(({ supplierId, createdBy, source, items }) => ({
            supplierId,
            createdBy,
            source,
            items: items.map(({ ingredientId, quantity, unitPrice }) => ({
              ingredientId,
              quantity,
              unitPrice,
            })),
          }))
          .sort((a, b) => a.supplierId!.localeCompare(b.supplierId!)),
      ).toEqual([
        {
          supplierId: 'mill',
          createdBy: null,
          source: 'auto',
          items: [
            { ingredientId: 'flour', quantity: '1.000', unitPrice: '50.00' },
          ],
        },
        {
          supplierId: `${ORG}-farm`,
          createdBy: null,
          source: 'auto',
          items: [
            { ingredientId: 'milk', quantity: '3.000', unitPrice: '200.00' },
          ],
        },
      ]);
      expect(await draftsOf(OTHER_ORG)).toEqual([
        expect.objectContaining({
          supplierId: `${OTHER_ORG}-farm`,
          items: [expect.objectContaining({ ingredientId: 'other-milk' })],
        }),
      ]);
    });

    it('已停業的門市不開草稿', async () => {
      await lowStock('milk', 500, 1000);
      await lowStock('other-milk', 500, 1000);
      await client.exec(
        `update organization set closed_at = now() where id = '${OTHER_ORG}'`,
      );

      expect(await service.generateDrafts()).toBe(1);
      expect(await draftsOf(OTHER_ORG)).toEqual([]);
    });

    it('補進同供應商既有的草稿，已在未結案採購單上的食材不再叫貨', async () => {
      const manual = await draft();
      await lowStock('milk', 500, 1000);
      await lowStock('flour', 500, 1000);
      await client.exec(
        `update ingredient set supplier_id = '${ORG}-farm' where id = 'flour'`,
      );

      expect(await service.generateDrafts()).toBe(1);
      const [merged] = await draftsOf(ORG);
      expect(merged.id).toBe(manual.id);
      expect(
        merged.items.map(({ ingredientId, quantity }) => [
          ingredientId,
          quantity,
        ]),
      ).toEqual(
        expect.arrayContaining([
          ['milk', '3.000'],
          ['cream', '1.500'],
          ['flour', '1.000'],
        ]),
      );
      expect(merged.items).toHaveLength(3);

      expect(await service.generateDrafts()).toBe(0);

      await setStatus(manual.id, 'submitted');
      expect(await service.generateDrafts()).toBe(0);

      await setStatus(manual.id, 'cancelled');
      expect(await service.generateDrafts()).toBe(1);
      const [fresh] = await draftsOf(ORG);
      expect(fresh.id).not.toBe(manual.id);
      expect(
        fresh.items.map(({ ingredientId }) => ingredientId).sort(),
      ).toEqual(['flour', 'milk']);
    });

    it('補進既有草稿後，編輯時讀到的 updatedAt 過期，修改回 409', async () => {
      const { id } = await draft();
      await client.exec(
        `update purchase_order set updated_at = updated_at - interval '1 second' where id = '${id}'`,
      );
      const opened = await service.findOne(ORG, id);
      await lowStock('flour', 500, 1000);
      await client.exec(
        `update ingredient set supplier_id = '${ORG}-farm' where id = 'flour'`,
      );

      expect(await service.generateDrafts()).toBe(1);

      expect(
        await failureOf(
          service.update(ORG, id, {
            expectedUpdatedAt: opened.updatedAt.toISOString(),
            items: [{ ingredientId: 'milk', quantity: '5' }],
          }),
        ),
      ).toEqual({ code: 'purchaseOrderModified', status: 409 });
      expect(
        (await service.findOne(ORG, id)).items
          .map(({ ingredientId }) => ingredientId)
          .sort(),
      ).toEqual(['cream', 'flour', 'milk']);
    });
  });
});
