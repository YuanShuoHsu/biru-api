import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderPricingService } from '../orders/order-pricing.service.js';

import { CouponsService } from './coupons.service.js';

describe('CouponsService.update', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: CouponsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new CouponsService(
      db as unknown as DrizzleDB,
      {} as OrderPricingService,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate coupon, organization cascade');
  });

  it('送 null 會清除最低消費、總量上限、每人上限與效期', async () => {
    const { id } = await service.create({
      code: 'LIMITED',
      discountType: 'fixed',
      discountValue: 50,
      minSubtotal: 300,
      perUserLimit: 1,
      totalLimit: 100,
      validFrom: '2026-10-01T00:00:00Z',
      validThrough: '2026-12-31T00:00:00Z',
    });

    const cleared = await service.update(id, {
      minSubtotal: null,
      perUserLimit: null,
      totalLimit: null,
      validFrom: null,
      validThrough: null,
    });

    expect(cleared).toMatchObject({
      minSubtotal: null,
      perUserLimit: null,
      totalLimit: null,
      validFrom: null,
      validThrough: null,
    });
  });

  const codeExists = { status: 400, response: { code: 'codeExists' } };
  const skipCodeCheck = (lookupsBefore = 0) => {
    const original = db.query.coupon.findFirst.bind(db.query.coupon);
    const findFirst = vi.spyOn(db.query.coupon, 'findFirst');
    for (let i = 0; i < lookupsBefore; i++)
      findFirst.mockImplementationOnce(original);
    findFirst.mockResolvedValueOnce(undefined);
    onTestFinished(() => findFirst.mockRestore());
  };

  it('檢查後才被別人建立的同名優惠碼，建立時回 codeExists', async () => {
    await service.create({
      code: 'SUMMER',
      discountType: 'fixed',
      discountValue: 50,
    });
    skipCodeCheck();

    await expect(
      service.create({
        code: 'summer',
        discountType: 'fixed',
        discountValue: 50,
      }),
    ).rejects.toMatchObject(codeExists);
  });

  it('檢查後才被別人改成的同名優惠碼，更新時回 codeExists', async () => {
    await service.create({
      code: 'SUMMER',
      discountType: 'fixed',
      discountValue: 50,
    });
    const { id } = await service.create({
      code: 'WINTER',
      discountType: 'fixed',
      discountValue: 50,
    });
    skipCodeCheck(1);

    await expect(service.update(id, { code: 'Summer' })).rejects.toMatchObject(
      codeExists,
    );
  });

  const fixedValueNotInteger = {
    status: 400,
    response: { code: 'fixedValueNotInteger' },
  };

  it('固定金額折扣不是整數就拒絕，百分比照收小數', async () => {
    await expect(
      service.create({
        code: 'HALF',
        discountType: 'fixed',
        discountValue: 10.5,
      }),
    ).rejects.toMatchObject(fixedValueNotInteger);
    await expect(
      service.create({
        code: 'PERCENT',
        discountType: 'percentage',
        discountValue: 12.5,
      }),
    ).resolves.toMatchObject({ discountValue: '12.50' });
  });

  it('更新時改成固定金額或改折扣值，都以更新後的值檢查整數', async () => {
    const { id } = await service.create({
      code: 'SWITCH',
      discountType: 'percentage',
      discountValue: 12.5,
    });

    await expect(
      service.update(id, { discountType: 'fixed' }),
    ).rejects.toMatchObject(fixedValueNotInteger);
    await expect(
      service.update(id, { discountType: 'fixed', discountValue: 12 }),
    ).resolves.toMatchObject({ discountType: 'fixed', discountValue: '12.00' });
    await expect(
      service.update(id, { discountValue: 0.4 }),
    ).rejects.toMatchObject(fixedValueNotInteger);
  });

  it('既有的小數固定金額券，帶原值更新其他欄位仍可儲存', async () => {
    const { id } = await service.create({
      code: 'LEGACY',
      discountType: 'fixed',
      discountValue: 10,
    });
    await client.query(
      `update coupon set discount_value = '10.50' where id = $1`,
      [id],
    );

    await expect(
      service.update(id, {
        discountType: 'fixed',
        discountValue: 10.5,
        isActive: false,
      }),
    ).resolves.toMatchObject({ discountValue: '10.50', isActive: false });
  });

  const scheduleInvalid = {
    status: 400,
    response: { code: 'scheduleInvalid' },
  };
  const createWindow = () =>
    service.create({
      code: 'WINDOW',
      discountType: 'fixed',
      discountValue: 50,
      validFrom: '2026-10-01T00:00:00Z',
      validThrough: '2026-12-31T00:00:00Z',
    });

  it('建立時效期開始不早於結束就拒絕', async () => {
    for (const validThrough of ['2026-10-01T00:00:00Z', '2026-12-31T00:00:00Z'])
      await expect(
        service.create({
          code: 'REVERSED',
          discountType: 'fixed',
          discountValue: 50,
          validFrom: '2026-12-31T00:00:00Z',
          validThrough,
        }),
      ).rejects.toMatchObject(scheduleInvalid);
  });

  it('只改效期的一端時和既有的另一端一起檢查', async () => {
    const { id } = await createWindow();

    await expect(
      service.update(id, { validFrom: '2027-01-01T00:00:00Z' }),
    ).rejects.toMatchObject(scheduleInvalid);
    await expect(
      service.update(id, { validThrough: '2026-10-01T00:00:00Z' }),
    ).rejects.toMatchObject(scheduleInvalid);
    await expect(
      service.update(id, {
        validFrom: '2027-01-01T00:00:00Z',
        validThrough: null,
      }),
    ).resolves.toMatchObject({ validThrough: null });
    await expect(
      service.update(id, { validFrom: null }),
    ).resolves.toMatchObject({ validFrom: null });
  });

  it('沒送效期的更新不檢查既有效期', async () => {
    const { id } = await createWindow();
    await client.exec(
      `update coupon set valid_from = valid_through + interval '1 day' where id = '${id}'`,
    );

    await expect(
      service.update(id, { isActive: false }),
    ).resolves.toMatchObject({ isActive: false });
  });

  it('改回整單券時清除原本指定的品項、分類、最多折幾份與需同點的分類', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'org', 'org', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
    const { id, requiredMenuSectionIds } = await service.create({
      applicableOrganizationIds: ['org'],
      code: 'ITEM',
      discountType: 'fixed',
      discountValue: 20,
      maxDiscountedQuantity: 1,
      menuItemIds: ['latte'],
      menuSectionIds: ['coffee'],
      requiredMenuSectionIds: ['dessert'],
      scope: 'item',
    });
    expect(requiredMenuSectionIds).toEqual(['dessert']);

    await expect(
      service.update(id, { requiredMenuSectionIds: ['drinks'] }),
    ).resolves.toMatchObject({
      menuItemIds: ['latte'],
      requiredMenuSectionIds: ['drinks'],
    });

    const updated = await service.update(id, { scope: 'order' });

    expect(updated).toMatchObject({
      maxDiscountedQuantity: null,
      menuItemIds: null,
      menuSectionIds: null,
      requiredMenuSectionIds: null,
      scope: 'order',
    });
  });

  it('整單券不存最多折幾份與需同點的分類', async () => {
    const created = await service.create({
      code: 'ORDER',
      discountType: 'fixed',
      discountValue: 20,
      maxDiscountedQuantity: 1,
      requiredMenuSectionIds: ['dessert'],
    });

    expect(created.maxDiscountedQuantity).toBeNull();
    expect(created.requiredMenuSectionIds).toBeNull();
  });

  it('沒送的欄位維持原值', async () => {
    const { id } = await service.create({
      code: 'KEEP',
      discountType: 'fixed',
      discountValue: 50,
      minSubtotal: 300,
      totalLimit: 100,
    });

    const updated = await service.update(id, { discountValue: 60 });

    expect(updated).toMatchObject({
      discountValue: '60.00',
      minSubtotal: '300.00',
      totalLimit: 100,
    });
  });

  describe('幣別由適用門市決定', () => {
    const insertStore = (id: string, currency: string) =>
      client.exec(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, currency) values ('${id}', '${id}', '${id}', now(), 'TW', '桃園市', '大園區', '中正東路一段', '${currency}')`,
      );
    const currencyMixed = { status: 400, response: { code: 'currencyMixed' } };
    const createFor = (applicableOrganizationIds: string[] | null) =>
      service.create({
        applicableOrganizationIds,
        code: `CUR-${applicableOrganizationIds?.join('-') ?? 'all'}`,
        discountType: 'fixed',
        discountValue: 50,
      });

    it('單店與多店採用這些門市共同的幣別', async () => {
      await insertStore('tokyo', 'JPY');
      await insertStore('osaka', 'JPY');

      await expect(createFor(['tokyo'])).resolves.toMatchObject({
        discountCurrency: 'JPY',
      });
      await expect(createFor(['tokyo', 'osaka'])).resolves.toMatchObject({
        discountCurrency: 'JPY',
      });
    });

    it('全部門市採用所有門市共同的幣別', async () => {
      await insertStore('tokyo', 'JPY');

      await expect(createFor(null)).resolves.toMatchObject({
        discountCurrency: 'JPY',
      });
    });

    it('適用門市混了不同幣別時拒絕建立與更新', async () => {
      await insertStore('taipei', 'TWD');
      await insertStore('tokyo', 'JPY');

      await expect(createFor(['taipei', 'tokyo'])).rejects.toMatchObject(
        currencyMixed,
      );
      await expect(createFor(null)).rejects.toMatchObject(currencyMixed);

      const { id } = await createFor(['taipei']);
      await expect(
        service.update(id, { applicableOrganizationIds: ['taipei', 'tokyo'] }),
      ).rejects.toMatchObject(currencyMixed);
    });

    it('沒有金額的百分比券可以跨不同幣別的門市', async () => {
      await insertStore('taipei', 'TWD');
      await insertStore('tokyo', 'JPY');
      const percentageFor = (applicableOrganizationIds: string[] | null) =>
        service.create({
          applicableOrganizationIds,
          code: `PCT-${applicableOrganizationIds?.join('-') ?? 'all'}`,
          discountType: 'percentage',
          discountValue: 10,
        });

      await expect(percentageFor(null)).resolves.toBeDefined();
      const { id } = await percentageFor(['taipei', 'tokyo']);

      await expect(
        service.update(id, { minSubtotal: 300 }),
      ).rejects.toMatchObject(currencyMixed);
      await expect(
        service.update(id, { discountType: 'fixed' }),
      ).rejects.toMatchObject(currencyMixed);
      await expect(
        service.update(id, { issueMinSpend: 500, issueTrigger: 'spend' }),
      ).rejects.toMatchObject(currencyMixed);
      await expect(
        service.create({
          applicableOrganizationIds: ['taipei', 'tokyo'],
          code: 'PCT-SPEND',
          discountType: 'percentage',
          discountValue: 10,
          issueMinSpend: 500,
          issueTrigger: 'spend',
        }),
      ).rejects.toMatchObject(currencyMixed);
    });

    it('建立與更新時都忽略送來的幣別', async () => {
      await insertStore('taipei', 'TWD');
      await insertStore('kaohsiung', 'TWD');

      const created = await service.create({
        applicableOrganizationIds: null,
        code: 'IGNORED',
        discountCurrency: 'JPY',
        discountType: 'fixed',
        discountValue: 50,
      });
      expect(created).toMatchObject({ discountCurrency: 'TWD' });

      await expect(
        service.update(created.id, {
          applicableOrganizationIds: ['taipei', 'kaohsiung'],
          discountCurrency: 'JPY',
        }),
      ).resolves.toMatchObject({ discountCurrency: 'TWD' });
    });

    it('沒改適用門市的更新不重算幣別', async () => {
      await insertStore('taipei', 'TWD');
      const { id } = await createFor(null);
      await insertStore('tokyo', 'JPY');

      await expect(
        service.update(id, { isActive: false }),
      ).resolves.toMatchObject({ discountCurrency: 'TWD', isActive: false });
    });
  });
});
