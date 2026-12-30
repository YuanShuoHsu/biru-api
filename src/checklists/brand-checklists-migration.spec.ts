import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite, createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { ChecklistTemplatesService } from './checklist-templates.service.js';
import { CreateChecklistTemplateDto } from './dto/checklist-template.dto.js';

const MIGRATION = '0437_brand_checklists';
const ITEMS_MIGRATION = '0443_brand_checklist_items';

describe(`${MIGRATION}：預設檢查表改成品牌共用`, () => {
  let client: PGlite;
  let before: string;
  let current: string;
  let service: ChecklistTemplatesService;

  beforeAll(async () => {
    current = migrationsBefore(ITEMS_MIGRATION);
    const seeded = createEmptyPGlite();
    const seededDb = drizzle(seeded, { schema });
    await migrate(seededDb, { migrationsFolder: current });
    const items = JSON.stringify(
      (
        await seeded.query(
          `select t.name, i.label, i.type, i.unit, i.min_value, i.max_value, i.sort_order
           from checklist_template t join checklist_template_item i on i.template_id = t.id`,
        )
      ).rows,
    );
    await seeded.close();

    before = migrationsBefore(MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
        select id, id, id, now(), 'TW', '桃園市', '大園區', '中正東路一段' from unnest(array['same', 'edited', 'deleted', 'untouched']) id;
      insert into checklist_setting (organization_id, default_templates_created_at) values
        ('same', now()), ('edited', now()), ('deleted', now());
      insert into checklist_template (id, organization_id, name, timing, enabled) values
        ('same-open', 'same', '開店', 'opening', true),
        ('same-close', 'same', '打烊', 'closing', false),
        ('edited-open', 'edited', '開店', 'opening', true);
    `);
    await client.query(
      `insert into checklist_template_item (id, template_id, label, type, unit, min_value, max_value, sort_order)
       select gen_random_uuid()::text, t.id, i.label, i.type::checklist_item_type, i.unit, i.min_value, i.max_value, i.sort_order
       from jsonb_to_recordset($1::jsonb) as i(name text, label text, type text, unit text, min_value numeric, max_value numeric, sort_order int)
       join checklist_template t on t.name = i.name`,
      [items],
    );
    await client.exec(`
      update checklist_template_item set max_value = 5 where template_id = 'edited-open' and label = '吧台冷藏溫度';
      insert into checklist_run (id, organization_id, template_id, business_date, template_snapshot) values
        ('same-run', 'same', 'same-open', '2026-12-20', '{"name":"開店"}'),
        ('edited-run', 'edited', 'edited-open', '2026-12-20', '{"name":"開店"}');
    `);
    await migrate(db, { migrationsFolder: current });
    service = new ChecklistTemplatesService(db as unknown as DrizzleDB);
  }, 120_000);

  afterAll(async () => {
    for (const folder of [before, current])
      rmSync(folder, { force: true, recursive: true });
    await client.close();
  });

  const inUse = async (organizationId: string) =>
    (await service.findInUse(organizationId)).map(
      ({ name, organizationId: owner }) => [name, owner],
    );

  it('品牌共用範本符合新增範本的規則，炸油達 25% 算超出範圍', async () => {
    const brand = await service.findBrand();
    expect(brand.map(({ items, name }) => [name, items.length])).toEqual([
      ['開店', 16],
      ['打烊', 18],
    ]);
    expect(brand[1].items.find(({ unit }) => unit === '%')).toMatchObject({
      minValue: 0,
      maxValue: 24.9,
    });
    for (const { items, name, timing } of brand)
      await expect(
        validate(
          plainToInstance(CreateChecklistTemplateDto, {
            name,
            timing,
            items: items.map(
              ({ id, label, maxValue, minValue, type, unit }) => ({
                id,
                label,
                maxValue,
                minValue,
                type,
                unit,
              }),
            ),
          }),
          { forbidNonWhitelisted: true, whitelist: true },
        ),
      ).resolves.toEqual([]);
  });

  it('沒改過預設範本的門市改用品牌的，過去的填寫紀錄接到品牌範本', async () => {
    const [opening] = await service.findBrand();

    await expect(inUse('same')).resolves.toEqual([['開店', null]]);
    await expect(
      client.query(
        "select template_id, template_snapshot from checklist_run where id = 'same-run'",
      ),
    ).resolves.toMatchObject({
      rows: [{ template_id: opening.id, template_snapshot: { name: '開店' } }],
    });
  });

  it('改過或刪掉的門市維持原樣，還沒打開過檢查表的門市直接用品牌的', async () => {
    await expect(inUse('edited')).resolves.toEqual([['開店', 'edited']]);
    await expect(
      client.query(
        "select template_id from checklist_run where id = 'edited-run'",
      ),
    ).resolves.toMatchObject({ rows: [{ template_id: 'edited-open' }] });
    await expect(inUse('deleted')).resolves.toEqual([]);
    await expect(inUse('untouched')).resolves.toEqual([
      ['開店', null],
      ['打烊', null],
    ]);
  });
});

describe(`${ITEMS_MIGRATION}：品牌檢查表的按鈕名稱與營業中檢查`, () => {
  let client: PGlite;
  let before: string;
  let service: ChecklistTemplatesService;

  beforeAll(async () => {
    before = migrationsBefore(ITEMS_MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });
    await client.exec(
      "update checklist_template_item set label = '改過的項目' where label like '%設為已送達%'",
    );
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ChecklistTemplatesService(db as unknown as DrizzleDB);
  }, 120_000);

  afterAll(async () => {
    rmSync(before, { force: true, recursive: true });
    await client.close();
  });

  it('營業中排在開店和打烊之間，新項目排在桌卡後面', async () => {
    const brand = await service.findBrand();
    expect(
      brand.map(({ items, name, timing }) => [name, timing, items.length]),
    ).toEqual([
      ['開店', 'opening', 18],
      ['營業中', 'anytime', 9],
      ['打烊', 'closing', 18],
    ]);
    expect(brand[0].items.slice(11, 15).map(({ label }) => label)).toEqual([
      '看每張桌子的 QR code 桌卡有沒有不見或褪色',
      '確認緊急出口、樓梯和滅火器前面沒有放東西',
      '看「公告與交接」，接手待處理的交接',
      '打開「訂單看板」和「廚房出單」，有出現「開始」時要按',
    ]);
  });

  it('改過文字的項目維持原樣', async () => {
    const [, , closing] = await service.findBrand();
    expect(closing.items[0].label).toBe('改過的項目');
  });
});
