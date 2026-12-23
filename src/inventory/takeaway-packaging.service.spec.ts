import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { TakeawayPackagingItemDto } from './dto/takeaway-packaging.dto.js';
import { TakeawayPackagingService } from './takeaway-packaging.service.js';

describe('TakeawayPackagingService', () => {
  let client: PGlite;
  let service: TakeawayPackagingService;

  const cell = (
    combination: string,
    recipeId: string,
  ): TakeawayPackagingItemDto => {
    const [servingTemperature, cupSize, cupSeal] = combination.split(':');

    return {
      servingTemperature,
      cupSize,
      cupSeal,
      recipeId,
    } as TakeawayPackagingItemDto;
  };

  const stored = async (organizationId = 'org') => {
    const { rows } = await client.query<{ id: string; cell: string }>(
      `select id, concat_ws(':', serving_temperature, cup_size, cup_seal, recipe_id) as cell
       from takeaway_packaging where organization_id = $1 order by cell`,
      [organizationId],
    );
    return rows;
  };

  const cellsOf = async (organizationId?: string) =>
    (await stored(organizationId)).map(({ cell: value }) => value);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new TakeawayPackagingService(db as unknown as DrizzleDB);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into menu (id, organization_id, name) values ('menu', 'org', '{"zh-TW":"菜單"}');
       insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
       insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'menu', 'latte');
       insert into recipe (id, organization_id, menu_item_id, name) values
         ('film-recipe', 'org', null, '{"zh-TW":"冰飲封膜"}'),
         ('lid-recipe', 'org', null, '{"zh-TW":"冰飲杯蓋"}'),
         ('sauce-recipe', 'org', null, '{"zh-TW":"紅醬"}'),
         ('latte-recipe', 'org', 'latte', '{"zh-TW":"拿鐵"}'),
         ('other-recipe', 'other', null, '{"zh-TW":"別家的封膜"}');
       insert into ingredient (id, organization_id, name, unit_code, price, eligible_quantity, eligible_quantity_unit_code, recipe_id) values
         ('cup', 'org', '{"zh-TW":"紙杯"}', 'H87', 3000, 1000, 'H87', null),
         ('film', 'org', '{"zh-TW":"封膜"}', 'H87', 1000, 2000, 'H87', null),
         ('lid', 'org', '{"zh-TW":"杯蓋"}', 'H87', null, null, null, null),
         ('sauce', 'org', '{"zh-TW":"紅醬"}', 'GRM', null, null, null, 'sauce-recipe');
       insert into recipe_ingredient (id, recipe_id, ingredient_id, required_quantity) values
         ('film-cup', 'film-recipe', 'cup', 1),
         ('film-film', 'film-recipe', 'film', 1),
         ('lid-cup', 'lid-recipe', 'cup', 1),
         ('lid-lid', 'lid-recipe', 'lid', 1);`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'truncate takeaway_packaging; delete from catalog_modifier_group;',
    );
  });

  const addCupModifiers = () =>
    client.exec(
      `insert into catalog_modifier_group (id, owner_organization_id, display_name) values
         ('size', null, '{"zh-TW":"杯型"}'),
         ('seal', null, '{"zh-TW":"封口方式"}'),
         ('other-size', 'other', '{"zh-TW":"別家的杯型"}');
       insert into catalog_modifier (id, catalog_modifier_group_id, display_name, cup_size, cup_seal, serving_temperatures) values
         ('large', 'size', '{"zh-TW":"大杯"}', '16oz', null, '{Iced}'),
         ('sip-lid', 'seal', '{"zh-TW":"就口杯蓋"}', null, 'lid', null),
         ('other-large', 'other-size', '{"zh-TW":"別家的大杯"}', '16oz', null, '{Hot}');`,
    );

  const combinationsOf = async (organizationId = 'org') =>
    (await service.findAll(organizationId)).map(
      ({ servingTemperature, cupSize, cupSeal }) =>
        `${servingTemperature}:${cupSize}:${cupSeal}`,
    );

  it('只列客人點得到的組合：大杯只有冷飲時不列熱飲大杯，也不看別家門市自己的選項', async () => {
    expect((await combinationsOf()).sort()).toEqual([
      'Hot:12oz:film',
      'Iced:12oz:film',
    ]);

    await addCupModifiers();

    expect((await combinationsOf()).sort()).toEqual([
      'Hot:12oz:film',
      'Hot:12oz:lid',
      'Iced:12oz:film',
      'Iced:12oz:lid',
      'Iced:16oz:film',
      'Iced:16oz:lid',
    ]);
  });

  it('已設定但目前點不到的組合仍列出，帶食譜名稱與每杯成本；缺單價時成本為 null，沒有 purchasing 權限時不回傳', async () => {
    await service.replaceAll('org', [
      cell('Iced:12oz:film', 'film-recipe'),
      cell('Iced:12oz:lid', 'lid-recipe'),
    ]);

    const rows = await service.findAll('org');
    const find = (cupSeal: string) =>
      rows.find(
        (row) => row.servingTemperature === 'Iced' && row.cupSeal === cupSeal,
      );

    expect(find('film')).toEqual({
      servingTemperature: 'Iced',
      cupSize: '12oz',
      cupSeal: 'film',
      recipeId: 'film-recipe',
      recipeName: { 'zh-TW': '冰飲封膜' },
      cost: 3.5,
    });
    expect(find('lid')).toMatchObject({ recipeId: 'lid-recipe', cost: null });
    expect(
      rows.find(({ servingTemperature }) => servingTemperature === 'Hot'),
    ).toMatchObject({ recipeId: null, recipeName: null, cost: null });

    const [withoutCost] = await service.findAll('org', false);
    expect(withoutCost).not.toHaveProperty('cost');
  });

  it('整組取代：沒列出的刪掉、改食譜時沿用同一列、沒變的不更新，也不動其他門市', async () => {
    await service.replaceAll('other', [cell('Hot:12oz:film', 'other-recipe')]);
    await service.replaceAll('org', [
      cell('Iced:12oz:film', 'film-recipe'),
      cell('Iced:12oz:lid', 'lid-recipe'),
      cell('Hot:12oz:film', 'film-recipe'),
    ]);
    await client.exec(
      `update takeaway_packaging set updated_at = '2026-01-01T00:00:00Z'`,
    );
    const before = await stored();

    await service.replaceAll('org', [
      cell('Iced:12oz:film', 'film-recipe'),
      cell('Hot:12oz:film', 'lid-recipe'),
    ]);

    expect(await cellsOf()).toEqual([
      'Hot:12oz:film:lid-recipe',
      'Iced:12oz:film:film-recipe',
    ]);
    expect((await stored()).map(({ id }) => id).sort()).toEqual(
      before
        .filter(({ cell: value }) => !value.includes(':lid:'))
        .map(({ id }) => id)
        .sort(),
    );
    const { rows } = await client.query(
      `select id from takeaway_packaging where organization_id = 'org' and updated_at > '2026-01-01T00:00:00Z'`,
    );
    expect(rows).toHaveLength(1);

    await service.replaceAll('org', []);

    expect(await cellsOf()).toEqual([]);
    expect(await cellsOf('other')).toEqual(['Hot:12oz:film:other-recipe']);
  });

  it.each([
    ['別家門市的食譜', 'other-recipe', 'recipeNotFound'],
    ['不存在的食譜', 'missing', 'recipeNotFound'],
    ['綁定品項的食譜', 'latte-recipe', 'takeawayPackagingRecipeBound'],
    ['自製食材的來源食譜', 'sauce-recipe', 'takeawayPackagingRecipeBound'],
  ])('拒絕%s，原本的設定不變', async (_, recipeId, code) => {
    await service.replaceAll('org', [cell('Iced:12oz:film', 'film-recipe')]);

    await expect(
      service.replaceAll('org', [cell('Hot:12oz:film', recipeId)]),
    ).rejects.toMatchObject({ response: { code } });

    expect(await cellsOf()).toEqual(['Iced:12oz:film:film-recipe']);
  });
});
