import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCatalogItemDto } from './create-catalog-item.dto.js';
import { UpdateCatalogItemDto } from './update-catalog-item.dto.js';

const name = {
  en: 'Malt cocoa latte',
  ja: 'モルトココアラテ',
  ko: '몰트 코코아 라떼',
  'zh-CN': '麦芽可可拿铁',
  'zh-TW': '麥芽可可拿鐵',
};

describe('catalog item excluded modifiers', () => {
  it.each([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 接受選項 id 清單並去重，也接受空陣列',
    async (cls) => {
      const dto = plainToInstance(cls, {
        name,
        excludedModifierIds: ['matcha', 'hojicha', 'matcha'],
      });
      expect(await validate(dto)).toEqual([]);
      expect(dto).toHaveProperty('excludedModifierIds', ['matcha', 'hojicha']);
      expect(
        await validate(plainToInstance(cls, { name, excludedModifierIds: [] })),
      ).toEqual([]);
    },
  );

  it.each([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 拒絕 null、非陣列、非字串的 id 與超過 100 個',
    async (cls) => {
      for (const excludedModifierIds of [
        null,
        'matcha',
        [1],
        Array.from({ length: 101 }, (_, index) => `modifier-${index}`),
      ])
        expect(
          (
            await validate(plainToInstance(cls, { name, excludedModifierIds }))
          ).map(({ property }) => property),
        ).toEqual(['excludedModifierIds']);
    },
  );
});

describe('catalog item modifier groups', () => {
  it.each([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 接受群組 id 清單並保留順序，也接受空陣列',
    async (cls) => {
      const dto = plainToInstance(cls, {
        name,
        modifierGroupIds: ['syrup', 'milk'],
      });
      expect(await validate(dto)).toEqual([]);
      expect(dto).toHaveProperty('modifierGroupIds', ['syrup', 'milk']);
      expect(
        await validate(plainToInstance(cls, { name, modifierGroupIds: [] })),
      ).toEqual([]);
    },
  );

  it.each([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 拒絕 null、非陣列、非字串的 id、重複的 id 與超過 100 個',
    async (cls) => {
      for (const modifierGroupIds of [
        null,
        'milk',
        [1],
        ['milk', 'syrup', 'milk'],
        Array.from({ length: 101 }, (_, index) => `group-${index}`),
      ])
        expect(
          (
            await validate(plainToInstance(cls, { name, modifierGroupIds }))
          ).map(({ property }) => property),
        ).toEqual(['modifierGroupIds']);
    },
  );
});
