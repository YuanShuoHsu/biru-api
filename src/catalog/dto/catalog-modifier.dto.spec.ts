import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCatalogModifierDto } from './create-catalog-modifier.dto.js';
import { UpdateCatalogModifierDto } from './update-catalog-modifier.dto.js';

const displayName = {
  en: 'Own cup',
  ja: 'マイカップ',
  ko: '개인 컵',
  'zh-CN': '自带杯',
  'zh-TW': '自備杯',
};

const errorsOf = async (cls: new () => object, fields: object) =>
  (await validate(plainToInstance(cls, fields))).map(
    ({ property }) => property,
  );

describe('catalog modifier cup fields', () => {
  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 接受自備杯、杯型與封口，杯型與封口可為 null',
    async (cls) => {
      expect(
        await errorsOf(cls, {
          displayName,
          customerProvidedCup: true,
          cupSize: '12oz',
          cupSeal: 'film',
        }),
      ).toEqual([]);
      expect(
        await errorsOf(cls, {
          displayName,
          cupSize: null,
          cupSeal: null,
        }),
      ).toEqual([]);
    },
  );

  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 拒絕 null 的自備杯與不在列舉內的杯型、封口',
    async (cls) => {
      expect(
        await errorsOf(cls, {
          displayName,
          customerProvidedCup: null,
          cupSize: '20oz',
          cupSeal: 'straw',
        }),
      ).toEqual(['customerProvidedCup', 'cupSize', 'cupSeal']);
    },
  );
});

describe('catalog modifier serving temperatures', () => {
  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 接受 null 與供應溫度清單，去重並依列舉順序排序',
    async (cls) => {
      expect(
        await errorsOf(cls, { displayName, servingTemperatures: null }),
      ).toEqual([]);
      const dto = plainToInstance(cls, {
        displayName,
        servingTemperatures: ['Hot', 'Iced', 'Hot'],
      });
      expect(await validate(dto)).toEqual([]);
      expect(dto).toHaveProperty('servingTemperatures', ['Iced', 'Hot']);
    },
  );

  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 拒絕空清單與不在列舉內的溫度',
    async (cls) => {
      expect(
        await errorsOf(cls, { displayName, servingTemperatures: [] }),
      ).toEqual(['servingTemperatures']);
      expect(
        await errorsOf(cls, { displayName, servingTemperatures: ['Warm'] }),
      ).toEqual(['servingTemperatures']);
    },
  );
});

describe('catalog modifier rules', () => {
  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 接受需要與排除的選項 id 清單並去重，也接受空陣列',
    async (cls) => {
      const dto = plainToInstance(cls, {
        displayName,
        requiresModifierIds: ['large', 'medium', 'large'],
        excludesModifierIds: [],
      });
      expect(await validate(dto)).toEqual([]);
      expect(dto).toMatchObject({
        requiresModifierIds: ['large', 'medium'],
        excludesModifierIds: [],
      });
    },
  );

  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%p 拒絕 null、非陣列、非字串的 id 與超過 100 個',
    async (cls) => {
      for (const ids of [
        null,
        'large',
        [1],
        Array.from({ length: 101 }, (_, index) => `modifier-${index}`),
      ])
        expect(
          await errorsOf(cls, {
            displayName,
            requiresModifierIds: ids,
            excludesModifierIds: ids,
          }),
        ).toEqual(['requiresModifierIds', 'excludesModifierIds']);
    },
  );
});

describe('catalog modifier rule ids', () => {
  it.each([
    [CreateCatalogModifierDto, 'requiresModifierIds'],
    [CreateCatalogModifierDto, 'excludesModifierIds'],
    [UpdateCatalogModifierDto, 'requiresModifierIds'],
    [UpdateCatalogModifierDto, 'excludesModifierIds'],
  ] as const)('%o 拒絕含空字串的 %s', async (cls, field) => {
    expect(
      await errorsOf(cls, { displayName, [field]: ['oat-milk', ''] }),
    ).toContain(field);
  });
});

describe('catalog modifier media', () => {
  const image = (index: number) => ({
    image: `https://images.example.com/catalogMedia/${index}.webp`,
  });
  const images = (length: number) =>
    Array.from({ length }, (_, index) => image(index));

  it.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
    '%o 收 10 張以內不重複的圖片，拒絕 null、非陣列與空網址',
    async (cls) => {
      const invalidProperties = (media: unknown) =>
        errorsOf(cls, { displayName, media });

      for (const media of [undefined, [], images(10)])
        expect(await invalidProperties(media)).toEqual([]);
      for (const media of [
        null,
        'photo',
        images(11),
        [image(0), image(0)],
        [{ image: '' }],
        [{}],
      ])
        expect(await invalidProperties(media)).toEqual(['media']);
    },
  );
});
