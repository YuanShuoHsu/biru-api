import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import { promotion } from '../db/schema/promotions.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MenuUpdatedEvent } from '../events/menu-updated.event.js';

import type { CreatePromotionDto } from './dto/create-promotion.dto.js';
import { PromotionsService } from './promotions.service.js';

const dto: CreatePromotionDto = {
  name: { 'zh-TW': '下午茶 9 折' },
  catalogItemIds: ['latte'],
  discountType: 'percentage',
  discountValue: 10,
};

const errorCode = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { getResponse: () => { code: string } }) =>
      error.getResponse().code,
  );

describe('PromotionsService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PromotionsService;
  const emit = vi.fn<(event: string, payload: MenuUpdatedEvent) => void>();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PromotionsService(
      db as unknown as DrizzleDB,
      {
        emit,
      } as unknown as EventEmitter2,
    );

    await client.exec(
      ['dayuan', 'zhongli', 'closed']
        .map(
          (id) =>
            `insert into organization (id, name, slug, created_at, closed_at, address_country, address_locality, address_region, street_address) values ('${id}', '${id}', '${id}', now(), ${id === 'closed' ? 'now()' : 'null'}, 'TW', '桃園市', '大園區', '中正東路一段');`,
        )
        .join('\n'),
    );
  });

  beforeEach(async () => {
    await db
      .insert(catalogSection)
      .values({ id: 'coffee', name: { 'zh-TW': '咖啡' } });
    await db.insert(catalogItem).values([
      { id: 'latte', name: { 'zh-TW': '拿鐵' } },
      {
        id: 'dayuan-only',
        name: { 'zh-TW': '大園限定' },
        ownerOrganizationId: 'dayuan',
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(promotion);
    await db.delete(catalogItem);
    await db.delete(catalogSection);
  });

  afterAll(async () => {
    await client.close();
  });

  it('建立後回傳品項與分類的名稱，沒帶的條件都是不限', async () => {
    const created = await service.create({
      ...dto,
      applicableOrganizationIds: [],
      availableHours: '',
      catalogItemIds: ['latte', 'latte'],
      catalogSectionIds: ['coffee'],
    });

    expect(created).toMatchObject({
      applicableOrganizationIds: null,
      availableHours: null,
      catalogItems: [{ id: 'latte', name: { 'zh-TW': '拿鐵' } }],
      catalogSections: [{ id: 'coffee', name: { 'zh-TW': '咖啡' } }],
      discountValue: '10.00',
      isActive: true,
      isMemberOnly: false,
      validFrom: null,
      validThrough: null,
    });
    await expect(service.findAll()).resolves.toEqual({
      data: [created],
      total: 1,
    });
  });

  it.each<[string, Partial<CreatePromotionDto>]>([
    ['percentageTooHigh', { discountValue: 101 }],
    ['fixedValueNotInteger', { discountType: 'fixed', discountValue: 9.5 }],
    ['targetsRequired', { catalogItemIds: [] }],
    ['targetNotFound', { catalogItemIds: ['gone'] }],
    ['targetNotFound', { catalogSectionIds: ['gone'] }],
    ['exclusiveTarget', { catalogItemIds: ['dayuan-only'] }],
    [
      'exclusiveTarget',
      {
        applicableOrganizationIds: ['dayuan', 'zhongli'],
        catalogItemIds: ['dayuan-only'],
      },
    ],
    ['applicableOrganizationNotFound', { applicableOrganizationIds: ['gone'] }],
    ['organizationClosed', { applicableOrganizationIds: ['closed'] }],
    [
      'scheduleInvalid',
      {
        validFrom: '2026-12-31T00:00:00Z',
        validThrough: '2026-12-01T00:00:00Z',
      },
    ],
  ])('不合規則時以 %s 拒絕', async (code, overrides) => {
    expect(await errorCode(service.create({ ...dto, ...overrides }))).toBe(
      code,
    );
    await expect(service.findAll()).resolves.toMatchObject({ total: 0 });
  });

  it('定額折抵的幣別依適用門市決定，不能跨幣別', async () => {
    await client.exec(
      `insert into organization (id, name, slug, currency, created_at, address_country, address_locality, address_region, street_address)
       values ('tokyo', 'tokyo', 'tokyo', 'JPY', now(), 'JP', '東京都', '千代田区', '丸の内')`,
    );
    const fixed = { ...dto, discountType: 'fixed', discountValue: 20 } as const;
    try {
      expect(await errorCode(service.create(fixed))).toBe('currencyMixed');
      expect(
        await errorCode(
          service.create({
            ...fixed,
            applicableOrganizationIds: ['dayuan', 'tokyo'],
          }),
        ),
      ).toBe('currencyMixed');
      await expect(
        service.create({ ...fixed, applicableOrganizationIds: ['tokyo'] }),
      ).resolves.toMatchObject({ discountCurrency: 'JPY' });
      await expect(
        service.create({ ...fixed, applicableOrganizationIds: ['dayuan'] }),
      ).resolves.toMatchObject({ discountCurrency: 'TWD' });
      await expect(service.create(dto)).resolves.toMatchObject({
        applicableOrganizationIds: null,
      });
    } finally {
      await client.exec(`delete from organization where id = 'tokyo'`);
    }
  });

  it('單店獨家的品項可以用在只適用該門市的促銷', async () => {
    await expect(
      service.create({
        ...dto,
        applicableOrganizationIds: ['dayuan'],
        catalogItemIds: ['dayuan-only'],
      }),
    ).resolves.toMatchObject({ applicableOrganizationIds: ['dayuan'] });
  });

  it('更新只改帶來的欄位，null 清除期限、時段與門市', async () => {
    const { id } = await service.create({
      ...dto,
      applicableOrganizationIds: ['dayuan'],
      availableHours: 'Mo-Fr 14:00-17:00',
      validThrough: '2027-01-31T15:59:59Z',
    });

    await expect(
      service.update(id, { discountValue: 20 }),
    ).resolves.toMatchObject({
      applicableOrganizationIds: ['dayuan'],
      availableHours: 'Mo-Fr 14:00-17:00',
      discountValue: '20.00',
      validThrough: new Date('2027-01-31T15:59:59Z'),
    });
    await expect(
      service.update(id, {
        applicableOrganizationIds: null,
        availableHours: null,
        validThrough: null,
      }),
    ).resolves.toMatchObject({
      applicableOrganizationIds: null,
      availableHours: null,
      discountValue: '20.00',
      validThrough: null,
    });
  });

  it('異動後通知適用過的門市重抓菜單，不限門市時通知全部', async () => {
    const notified = () => {
      const ids = emit.mock.calls.map(
        ([event, { organizationId }]) => `${event}:${organizationId}`,
      );
      emit.mockClear();
      return ids.sort();
    };
    emit.mockClear();

    const { id } = await service.create({
      ...dto,
      applicableOrganizationIds: ['dayuan'],
    });
    expect(notified()).toEqual(['menu.updated:dayuan']);

    await service.update(id, { applicableOrganizationIds: ['zhongli'] });
    expect(notified()).toEqual(['menu.updated:dayuan', 'menu.updated:zhongli']);

    await service.update(id, { applicableOrganizationIds: null });
    expect(notified()).toEqual([
      'menu.updated:closed',
      'menu.updated:dayuan',
      'menu.updated:zhongli',
    ]);

    await service.remove(id);
    expect(notified()).toHaveLength(3);
  });

  it('更新時和已存的欄位一起檢查', async () => {
    const { id } = await service.create({ ...dto, discountValue: 50.5 });

    expect(await errorCode(service.update(id, { discountType: 'fixed' }))).toBe(
      'fixedValueNotInteger',
    );
    expect(await errorCode(service.update(id, { catalogItemIds: [] }))).toBe(
      'targetsRequired',
    );
  });

  it('品項刪除後仍能改其他欄位，名稱回傳 null', async () => {
    const { id } = await service.create(dto);
    await db.delete(catalogItem).where(eq(catalogItem.id, 'latte'));

    await expect(
      service.update(id, { isActive: false }),
    ).resolves.toMatchObject({
      catalogItems: [{ id: 'latte', name: null }],
      isActive: false,
    });
  });

  it('門市只列出適用本店的促銷', async () => {
    const everywhere = await service.create(dto);
    await service.create({ ...dto, applicableOrganizationIds: ['zhongli'] });

    await expect(
      service.findAllForOrganization('dayuan'),
    ).resolves.toMatchObject({ data: [{ id: everywhere.id }], total: 1 });
    await expect(
      service.findAllForOrganization('zhongli'),
    ).resolves.toMatchObject({ total: 2 });
  });

  it('刪除後留在刪除紀錄，找不到時回 notFound', async () => {
    const { id } = await service.create(dto);
    await service.remove(id);

    const { rows } = await client.query(
      `select 1 from deleted_record where table_name = 'promotion' and record_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(await errorCode(service.remove(id))).toBe('notFound');
    expect(await errorCode(service.findOne(id))).toBe('notFound');
    expect(await errorCode(service.update(id, {}))).toBe('notFound');
  });
});
