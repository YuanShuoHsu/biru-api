import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { ChecklistTemplatesService } from './checklist-templates.service.js';

const temperature = {
  label: '冷藏庫溫度',
  type: 'number' as const,
  unit: '°C',
  minValue: 0,
  maxValue: 7,
};

describe('ChecklistTemplatesService', () => {
  let client: PGlite;
  let service: ChecklistTemplatesService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ChecklistTemplatesService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路一段');
    `);
  });

  it('新增後依序列出範本與項目，勾選項目不留單位與範圍', async () => {
    const opening = await service.create('biru', {
      name: '開店',
      timing: 'opening',
      items: [
        { label: '開燈', type: 'check', unit: '盞', minValue: 1, maxValue: 2 },
        temperature,
      ],
    });
    const closing = await service.create('biru', {
      name: '打烊',
      timing: 'closing',
      enabled: false,
      items: [],
    });

    expect(opening).toMatchObject({
      organizationId: 'biru',
      enabled: true,
      sortOrder: 0,
      items: [
        {
          label: '開燈',
          type: 'check',
          unit: null,
          minValue: null,
          maxValue: null,
          sortOrder: 0,
        },
        { ...temperature, sortOrder: 1 },
      ],
    });
    expect(closing).toMatchObject({ enabled: false, sortOrder: 1, items: [] });
    await expect(service.findForStore('biru')).resolves.toEqual([
      opening,
      closing,
    ]);
    await expect(service.findForStore('cafe')).resolves.toEqual([]);
  });

  it('下限大於上限時拒絕，不寫入範本', async () => {
    const error = await service
      .create('biru', {
        name: '溫度',
        timing: 'anytime',
        items: [{ ...temperature, minValue: 8 }],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'checklistItemInvalidRange',
    });
    await expect(service.findForStore('biru')).resolves.toEqual([]);
  });

  it('更新時不帶 items 就保留；帶上時有 id 的保留 id 並更新、沒有 id 的新增、沒列出的刪除', async () => {
    const created = await service.create('biru', {
      name: '溫度',
      timing: 'anytime',
      items: [temperature, { label: '冷凍庫', type: 'number' }],
    });
    const [fridge, freezer] = created.items;

    const renamed = await service.update('biru', created.id, { name: '設備' });
    expect(renamed.items).toEqual(created.items);

    const updated = await service.update('biru', created.id, {
      items: [
        { label: '開燈', type: 'check' },
        { ...temperature, id: fridge.id, maxValue: 5 },
      ],
    });
    expect(updated).toMatchObject({
      name: '設備',
      items: [
        { label: '開燈', type: 'check', sortOrder: 0 },
        { ...temperature, id: fridge.id, maxValue: 5, sortOrder: 1 },
      ],
    });
    expect(updated.items).toHaveLength(2);
    expect(updated.items.map(({ id }) => id)).not.toContain(freezer.id);

    await expect(
      service.update('biru', created.id, {
        items: [{ ...temperature, minValue: 6, maxValue: 5 }],
      }),
    ).rejects.toMatchObject({
      response: { code: 'checklistItemInvalidRange' },
    });
  });

  it('開啟後範本已被別人改過時回 409，保留對方新增的項目', async () => {
    const { id, items, updatedAt } = await service.create('biru', {
      name: '開店',
      timing: 'opening',
      items: [temperature],
    });
    await client.query(
      "update checklist_template set updated_at = updated_at - interval '1 minute' where id = $1",
      [id],
    );
    const opened = new Date(updatedAt.getTime() - 60_000).toISOString();
    const [{ id: itemId }] = items;

    const saved = await service.update('biru', id, {
      expectedUpdatedAt: opened,
      items: [
        { ...temperature, id: itemId },
        { label: '開燈', type: 'check' },
      ],
    });
    await expect(
      service.update('biru', id, {
        expectedUpdatedAt: opened,
        items: [{ ...temperature, id: itemId, label: '冷凍庫溫度' }],
      }),
    ).rejects.toThrow(ConflictException);

    await expect(service.findForStore('biru')).resolves.toEqual([saved]);
    await expect(
      service.update('biru', id, {
        expectedUpdatedAt: saved.updatedAt.toISOString(),
        name: '開店檢查',
      }),
    ).resolves.toMatchObject({ name: '開店檢查' });
  });

  it('項目 id 不屬於這份範本、重複或在新增時帶上都回 404，不改到任何項目', async () => {
    const created = await service.create('biru', {
      name: '溫度',
      timing: 'anytime',
      items: [temperature],
    });
    const other = await service.create('biru', {
      name: '開店',
      timing: 'opening',
      items: [{ label: '開燈', type: 'check' }],
    });
    const [own] = created.items;
    const [foreign] = other.items;

    for (const items of [
      [{ ...temperature, id: foreign.id }],
      [
        { ...temperature, id: own.id },
        { ...temperature, id: own.id },
      ],
    ])
      await expect(
        service.update('biru', created.id, { name: '改名', items }),
      ).rejects.toMatchObject({
        response: { code: 'checklistItemNotFound' },
      });
    await expect(
      service.create('biru', {
        name: '打烊',
        timing: 'closing',
        items: [{ ...temperature, id: own.id }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(service.findForStore('biru')).resolves.toEqual([
      created,
      other,
    ]);
  });

  it('別店的範本更新與刪除都回 404，也不會被改到', async () => {
    const other = await service.create('cafe', {
      name: '開店',
      timing: 'opening',
      items: [temperature],
    });

    await expect(
      service.update('biru', other.id, { name: '改名', items: [] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove('biru', other.id)).rejects.toMatchObject({
      response: { code: 'checklistTemplateNotFound' },
    });
    await expect(service.findForStore('cafe')).resolves.toEqual([other]);
  });

  it('刪除範本連同項目，保留執行紀錄的快照', async () => {
    const created = await service.create('biru', {
      name: '開店',
      timing: 'opening',
      items: [temperature],
    });
    await client.query(
      `insert into checklist_run (id, organization_id, template_id, business_date, template_snapshot)
       values ('run', 'biru', $1, '2026-11-14', '{}')`,
      [created.id],
    );

    await service.remove('biru', created.id);

    await expect(service.findForStore('biru')).resolves.toEqual([]);
    const { rows } = await client.query(
      `select template_id, (select count(*)::int from checklist_template_item) as items from checklist_run`,
    );
    expect(rows).toEqual([{ template_id: null, items: 0 }]);
  });

  it('排序只動自己門市的範本', async () => {
    const create = (name: string) =>
      service.create('biru', { name, timing: 'anytime', items: [] });
    const first = await create('開店');
    const second = await create('打烊');
    const third = await create('溫度');
    const other = await service.create('cafe', {
      name: '開店',
      timing: 'opening',
      items: [],
    });

    await service.reorder('biru', [third.id, other.id, first.id, second.id]);

    const ordered = await service.findForStore('biru');
    expect(ordered.map(({ id }) => id)).toEqual([
      third.id,
      first.id,
      second.id,
    ]);
    await expect(service.findForStore('cafe')).resolves.toMatchObject([
      { id: other.id, sortOrder: other.sortOrder },
    ]);
  });

  describe('品牌共用範本', () => {
    const save = {
      enabled: true,
      excludedItemIds: [],
      expectedStoreUpdatedAt: null,
      items: [],
    };
    const createBrand = () =>
      service.create(null, {
        name: '打烊',
        timing: 'closing',
        items: [temperature, { label: '換炸油', type: 'check' }],
      });

    it('所有門市都看得到並排在自己的範本前面，品牌改一次每間店都更新', async () => {
      const own = await service.create('biru', {
        name: '本店',
        timing: 'anytime',
        items: [temperature],
      });
      const brand = await createBrand();

      await service.update(null, brand.id, { name: '打烊（新）' });

      await expect(service.findForStore('biru')).resolves.toMatchObject([
        { id: brand.id, name: '打烊（新）', organizationId: null },
        { id: own.id },
      ]);
      await expect(service.findForStore('cafe')).resolves.toMatchObject([
        { id: brand.id, name: '打烊（新）' },
      ]);
      await expect(service.findBrand()).resolves.toHaveLength(1);
    });

    it('門市加的項目與不適用的項目只影響自己，品牌更新項目時不會動到', async () => {
      const brand = await createBrand();
      const [fridge, oil] = brand.items;

      await service.updateForStore('biru', brand.id, {
        ...save,
        excludedItemIds: [oil.id],
        items: [{ label: '收露台桌椅', type: 'check' }],
      });
      await service.update(null, brand.id, {
        items: [
          { ...temperature, id: fridge.id, maxValue: 5 },
          { id: oil.id, label: '換炸油', type: 'check' },
          { label: '鎖門', type: 'check' },
        ],
      });

      const [inUse] = await service.findInUse('biru');
      expect(
        inUse.items.map(({ isStoreItem, label, maxValue }) => [
          label,
          maxValue,
          isStoreItem,
        ]),
      ).toEqual([
        ['冷藏庫溫度', 5, false],
        ['鎖門', null, false],
        ['收露台桌椅', null, true],
      ]);
      const [cafe] = await service.findInUse('cafe');
      expect(cafe.items.map(({ label }) => label)).toEqual([
        '冷藏庫溫度',
        '換炸油',
        '鎖門',
      ]);
      const [listed] = await service.findBrand();
      expect(listed.items).toHaveLength(3);
    });

    it('門市可以不使用；品牌停用後所有門市都不再列出', async () => {
      const brand = await createBrand();
      await service.updateForStore('biru', brand.id, {
        ...save,
        enabled: false,
      });

      await expect(service.findInUse('biru')).resolves.toEqual([]);
      await expect(service.findForStore('biru')).resolves.toMatchObject([
        { enabled: false },
      ]);
      await expect(service.findInUse('cafe')).resolves.toHaveLength(1);

      await service.update(null, brand.id, { enabled: false });
      await expect(service.findForStore('cafe')).resolves.toEqual([]);
      await expect(
        service.updateForStore('cafe', brand.id, save),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('門市不能改寫品牌範本，也不能動到別店或品牌的項目', async () => {
      const brand = await createBrand();
      const own = await service.create('biru', {
        name: '本店',
        timing: 'anytime',
        items: [temperature],
      });
      const cafe = await service.updateForStore('cafe', brand.id, {
        ...save,
        items: [{ label: '咖啡店的', type: 'check' }],
      });

      await expect(
        service.update('biru', brand.id, { name: '改名' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.remove('biru', brand.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        service.update(null, own.id, { name: '改名' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      for (const { id } of cafe.items)
        await expect(
          service.updateForStore('biru', brand.id, {
            ...save,
            items: [{ id, label: '改', type: 'check' }],
          }),
        ).rejects.toMatchObject({
          response: { code: 'checklistItemNotFound' },
        });
      await expect(service.findForStore('cafe')).resolves.toEqual([cafe]);
    });

    it('開啟後這間門市的調整已被別人改過時回 409', async () => {
      const brand = await createBrand();
      const saved = await service.updateForStore('biru', brand.id, save);

      await expect(
        service.updateForStore('biru', brand.id, { ...save, enabled: false }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.updateForStore('biru', brand.id, {
          ...save,
          enabled: false,
          expectedStoreUpdatedAt: saved.storeUpdatedAt!.toISOString(),
        }),
      ).resolves.toMatchObject({ enabled: false });
    });
  });
});
