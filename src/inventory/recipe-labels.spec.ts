import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { seedStoreMenu } from '../../test/store-menu.js';
import * as schema from '../db/schema/index.js';
import {
  ingredient,
  recipe,
  recipeIngredient,
  type Ingredient,
} from '../db/schema/inventory.js';
import { menu } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  UNDERIVABLE_LABELS,
  recipeLabelsOf,
  vegetarianCategoryOf,
} from './recipe-labels.js';

const ORG = 'org';
const OTHER_ORG = 'other';

const NONE = {
  containsMeat: false,
  containsEgg: false,
  containsMilk: false,
  containsFivePungent: false,
};

describe('vegetarianCategoryOf', () => {
  it.each([
    [{}, 'Vegan'],
    [{ containsEgg: true }, 'Ovo'],
    [{ containsMilk: true }, 'Lacto'],
    [{ containsEgg: true, containsMilk: true }, 'OvoLacto'],
    [{ containsFivePungent: true }, 'FivePungent'],
    [
      { containsFivePungent: true, containsEgg: true, containsMilk: true },
      'FivePungent',
    ],
    [{ containsMeat: true }, null],
    [{ containsMeat: true, containsFivePungent: true }, null],
  ])('%o → %s', (flags, expected) => {
    expect(vegetarianCategoryOf({ ...NONE, ...flags })).toBe(expected);
  });
});

describe('recipeLabelsOf', () => {
  let client: PGlite;
  let db: DrizzleDB;

  const addIngredient = (
    id: string,
    labels: Partial<Ingredient> = {},
    organizationId = ORG,
  ) =>
    db.insert(ingredient).values({
      id,
      organizationId,
      name: { 'zh-TW': id },
      unitCode: 'GRM',
      labelsConfirmed: true,
      ...labels,
    });

  const addRecipe = async (
    id: string,
    target: { menuItemId?: string; modifierId?: string },
    ingredientIds: string[],
    organizationId = ORG,
  ) => {
    await db
      .insert(recipe)
      .values({ id, organizationId, name: { 'zh-TW': id }, ...target });
    if (ingredientIds.length)
      await db.insert(recipeIngredient).values(
        ingredientIds.map((ingredientId) => ({
          id: `${id}-${ingredientId}`,
          recipeId: id,
          ingredientId,
          requiredQuantity: '10',
        })),
      );
  };

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;

    for (const id of [ORG, OTHER_ORG])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
    await db.insert(menu).values([
      { id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } },
      {
        id: 'other-menu',
        organizationId: OTHER_ORG,
        name: { 'zh-TW': '菜單' },
      },
    ]);
    await seedStoreMenu(db, {
      items: [
        'carbonara',
        'surf-and-turf',
        'omelette',
        'latte',
        'scallion-pancake',
        'plain-water',
        'jelly',
        'butter-toast',
        'panna-cotta',
        'custard',
        'sauced-rice',
        'cheese-toast',
        'fish-soup',
        'unlabeled',
      ]
        .map((id) => ({ id, menuId: 'menu', name: { 'zh-TW': id } }))
        .concat({
          id: 'elsewhere',
          menuId: 'other-menu',
          name: { 'zh-TW': '別店' },
        }),
      modifierGroups: [{ id: 'extras', displayName: { 'zh-TW': '加料' } }],
      modifiers: [
        {
          id: 'add-bacon',
          menuId: 'menu',
          catalogModifierGroupId: 'extras',
          displayName: { 'zh-TW': '加培根' },
        },
        {
          id: 'oat-milk',
          menuId: 'menu',
          catalogModifierGroupId: 'extras',
          displayName: { 'zh-TW': '換燕麥奶' },
        },
      ],
    });

    await addIngredient('bacon', {
      animalOrigins: { pork: ['US', 'CA'] },
      containsMeat: true,
      allergens: ['Soybean'],
    });
    await addIngredient('ham', {
      animalOrigins: { pork: ['US', 'DK'] },
      containsMeat: true,
    });
    await addIngredient('beef', {
      animalOrigins: { beef: ['AU'] },
      containsMeat: true,
    });
    await addIngredient('shrimp', {
      containsMeat: true,
      allergens: ['Crustacean'],
    });
    await addIngredient('pasta', { allergens: ['Gluten', 'Egg'] });
    await addIngredient('egg', { containsEgg: true, allergens: ['Egg'] });
    await addIngredient('milk', { containsMilk: true, allergens: ['Milk'] });
    await addIngredient('oats', {
      allergens: ['Gluten'],
      geneticallyModified: true,
    });
    await addIngredient('scallion', { containsFivePungent: true });
    await addIngredient('flour', { allergens: ['Gluten'] });
    await addIngredient('water');
    await addIngredient('gelatin', { labelsConfirmed: false });
    await addIngredient('butter', {
      containsMilk: true,
      labelsConfirmed: false,
    });
    await addIngredient('cheese', { allergens: ['Milk'] });
    await addIngredient('egg-tofu', { containsEgg: true });
    await addIngredient('fish-stock', { allergens: ['Fish'] });
    await addIngredient(
      'foreign-pork',
      {
        animalOrigins: { pork: ['JP'] },
        containsMeat: true,
      },
      OTHER_ORG,
    );

    // 自製培根奶醬：標示存預設值，由來源食譜推算
    await addRecipe('cream-sauce-recipe', {}, ['ham', 'milk']);
    await addIngredient('cream-sauce', { recipeId: 'cream-sauce-recipe' });

    await addRecipe('carbonara-recipe', { menuItemId: 'carbonara' }, [
      'bacon',
      'pasta',
      'cream-sauce',
    ]);
    await addRecipe('surf-and-turf-recipe', { menuItemId: 'surf-and-turf' }, [
      'bacon',
      'beef',
      'shrimp',
    ]);
    await addRecipe('omelette-recipe', { menuItemId: 'omelette' }, ['egg']);
    await addRecipe('latte-recipe', { menuItemId: 'latte' }, ['milk']);
    await addRecipe(
      'scallion-pancake-recipe',
      { menuItemId: 'scallion-pancake' },
      ['scallion', 'egg', 'flour'],
    );
    await addRecipe('plain-water-recipe', { menuItemId: 'plain-water' }, [
      'water',
    ]);
    await addRecipe('jelly-recipe', { menuItemId: 'jelly' }, [
      'water',
      'gelatin',
    ]);
    await addRecipe('butter-toast-recipe', { menuItemId: 'butter-toast' }, [
      'flour',
      'butter',
    ]);
    await addRecipe('panna-cotta-recipe', { menuItemId: 'panna-cotta' }, [
      'milk',
      'bacon',
      'gelatin',
    ]);
    await addRecipe('unlabeled-sauce-recipe', {}, ['egg', 'gelatin']);
    await addIngredient('unlabeled-sauce', {
      recipeId: 'unlabeled-sauce-recipe',
    });
    await addRecipe('custard-recipe', { menuItemId: 'custard' }, [
      'flour',
      'unlabeled-sauce',
    ]);
    await addRecipe('empty-sauce-recipe', {}, []);
    await addIngredient('empty-sauce', { recipeId: 'empty-sauce-recipe' });
    await addRecipe('sauced-rice-recipe', { menuItemId: 'sauced-rice' }, [
      'flour',
      'empty-sauce',
    ]);
    await addRecipe('cheese-toast-recipe', { menuItemId: 'cheese-toast' }, [
      'flour',
      'cheese',
      'egg-tofu',
    ]);
    await addRecipe('fish-soup-recipe', { menuItemId: 'fish-soup' }, [
      'fish-stock',
    ]);
    await addRecipe('unlabeled-recipe', { menuItemId: 'unlabeled' }, []);
    await addRecipe('add-bacon-recipe', { modifierId: 'add-bacon' }, ['bacon']);
    await addRecipe('oat-milk-recipe', { modifierId: 'oat-milk' }, ['oats']);
    await addRecipe(
      'elsewhere-recipe',
      { menuItemId: 'elsewhere' },
      ['foreign-pork'],
      OTHER_ORG,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('多個原料的產地去重後依國家代碼排序，自製半成品帶出來源食譜原料的產地、過敏原與素食旗標', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('carbonara')).toEqual({
      animalOrigins: { pork: ['CA', 'DK', 'US'] },
      geneticallyModified: false,
      allergens: ['Milk', 'Egg', 'Gluten', 'Soybean'],
      vegetarianCategory: null,
      derivable: true,
      complete: true,
    });
  });

  it('豬肉與牛肉並存時各自列出，含海鮮的不是素食', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('surf-and-turf')).toMatchObject({
      animalOrigins: { pork: ['CA', 'US'], beef: ['AU'] },
      allergens: ['Crustacean', 'Soybean'],
      vegetarianCategory: null,
    });
  });

  it('依原料判定素食五類，沒有畜種產地時 animalOrigins 為空物件', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);
    const categoryOf = (id: string) => menuItems.get(id)?.vegetarianCategory;

    expect(categoryOf('omelette')).toBe('Ovo');
    expect(categoryOf('latte')).toBe('Lacto');
    expect(categoryOf('scallion-pancake')).toBe('FivePungent');
    expect(menuItems.get('latte')).toMatchObject({
      animalOrigins: {},
      complete: true,
    });
  });

  it('確認過標示且都不含的原料判定為全素', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('plain-water')).toMatchObject({
      allergens: [],
      vegetarianCategory: 'Vegan',
      complete: true,
    });
  });

  it('填了部分標示但還沒確認時不完整，只列出已知的過敏原', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('butter-toast')).toMatchObject({
      allergens: ['Milk', 'Gluten'],
      vegetarianCategory: null,
      complete: false,
    });
  });

  it('原料還沒確認標示時不判定為全素', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('jelly')).toEqual({
      animalOrigins: {},
      geneticallyModified: false,
      allergens: [],
      vegetarianCategory: null,
      derivable: true,
      complete: false,
    });
  });

  it('只要一項原料沒確認就不完整，已填的產地與過敏原照列', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('panna-cotta')).toEqual({
      animalOrigins: { pork: ['CA', 'US'] },
      geneticallyModified: false,
      allergens: ['Milk', 'Soybean'],
      vegetarianCategory: null,
      derivable: true,
      complete: false,
    });
  });

  it('自製半成品的來源食譜有原料沒確認，或來源食譜沒有原料時都不完整', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('custard')).toMatchObject({
      allergens: ['Egg', 'Gluten'],
      vegetarianCategory: null,
      complete: false,
    });
    expect(menuItems.get('sauced-rice')).toMatchObject({
      allergens: ['Gluten'],
      vegetarianCategory: null,
      complete: false,
    });
  });

  it('過敏原與素食旗標只填一邊時，以含有的那邊為準', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('cheese-toast')).toMatchObject({
      allergens: ['Milk', 'Egg', 'Gluten'],
      vegetarianCategory: 'OvoLacto',
      complete: true,
    });
    expect(menuItems.get('fish-soup')).toMatchObject({
      allergens: ['Fish'],
      vegetarianCategory: null,
      complete: true,
    });
  });

  it('客製選項的食譜另外回傳，含基改原料時標示', async () => {
    const { modifiers } = await recipeLabelsOf(db, ORG);

    expect(modifiers.get('add-bacon')).toMatchObject({
      animalOrigins: { pork: ['CA', 'US'] },
      vegetarianCategory: null,
    });
    expect(modifiers.get('oat-milk')).toEqual({
      animalOrigins: {},
      geneticallyModified: true,
      allergens: ['Gluten'],
      vegetarianCategory: 'Vegan',
      derivable: true,
      complete: true,
    });
  });

  it('食譜沒有原料時無法推算；沒有食譜的品項與別店的食譜不在結果裡', async () => {
    const { menuItems } = await recipeLabelsOf(db, ORG);

    expect(menuItems.get('unlabeled')).toEqual(UNDERIVABLE_LABELS);
    expect(menuItems.has('elsewhere')).toBe(false);
  });

  it('指定品項時只算這些品項的食譜', async () => {
    const { menuItems, modifiers } = await recipeLabelsOf(db, ORG, [
      'latte',
      'omelette',
    ]);

    expect([...menuItems.keys()].sort()).toEqual(['latte', 'omelette']);
    expect(modifiers.size).toBe(0);
    expect((await recipeLabelsOf(db, ORG, [])).menuItems.size).toBe(0);
  });
});
