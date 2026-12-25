import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCatalogItemDto } from './create-catalog-item.dto.js';
import { UpdateCatalogItemDto } from './update-catalog-item.dto.js';

type Dto = new () => Pick<
  CreateCatalogItemDto,
  'addOns' | 'excludedModifierIds' | 'modifierGroupIds'
>;

const name = {
  en: 'Malt cocoa latte',
  ja: 'モルトココアラテ',
  ko: '몰트 코코아 라떼',
  'zh-CN': '麦芽可可拿铁',
  'zh-TW': '麥芽可可拿鐵',
};

describe('catalog item excluded modifiers', () => {
  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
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

  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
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
  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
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

  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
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

describe('catalog item add-ons', () => {
  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 接受加購品項與分類並保留順序，也接受空陣列',
    async (cls) => {
      const addOns = [
        { catalogSectionId: 'cake', price: null },
        { catalogItemId: 'latte', price: '30' },
        { catalogItemId: 'mocha' },
      ];
      const dto = plainToInstance(cls, { name, addOns });
      expect(await validate(dto)).toEqual([]);
      expect(dto).toHaveProperty('addOns', addOns);
      expect(
        await validate(plainToInstance(cls, { name, addOns: [] })),
      ).toEqual([]);
    },
  );

  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 拒絕 null、非陣列、非物件或 null 的加購、空字串或非字串的 id、重複的目標與超過 100 個',
    async (cls) => {
      for (const addOns of [
        null,
        { catalogItemId: 'latte' },
        ['latte'],
        [null],
        [{ catalogItemId: '' }],
        [{ catalogSectionId: '' }],
        [{ catalogItemId: '', catalogSectionId: 'cake' }],
        [{ catalogItemId: 1 }],
        [{ catalogSectionId: ['cake'] }],
        [
          { catalogItemId: 'latte' },
          { catalogSectionId: 'cake' },
          { catalogItemId: 'latte' },
        ],
        [{ catalogSectionId: 'cake' }, { catalogSectionId: 'cake' }],
        [{ catalogItemId: 'latte', price: '-1' }],
        [{ catalogItemId: 'latte', price: 30 }],
        [
          { catalogItemId: 'latte', price: '30' },
          { catalogItemId: 'latte', price: '20' },
        ],
        Array.from({ length: 101 }, (_, index) => ({
          catalogItemId: `item-${index}`,
        })),
      ])
        expect(
          (await validate(plainToInstance(cls, { name, addOns }))).map(
            ({ property }) => property,
          ),
        ).toEqual(['addOns']);
    },
  );

  it.each<Dto>([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%p 同一 id 分別作為品項與分類時不算重複',
    async (cls) => {
      expect(
        await validate(
          plainToInstance(cls, {
            name,
            addOns: [{ catalogItemId: 'cake' }, { catalogSectionId: 'cake' }],
          }),
        ),
      ).toEqual([]);
    },
  );
});

describe('catalog item id arrays', () => {
  it.each<[Dto, string]>([
    [CreateCatalogItemDto, 'excludedModifierIds'],
    [CreateCatalogItemDto, 'modifierGroupIds'],
    [UpdateCatalogItemDto, 'excludedModifierIds'],
    [UpdateCatalogItemDto, 'modifierGroupIds'],
  ])('%o 拒絕含空字串的 %s', async (cls, field) => {
    const errors = await validate(
      plainToInstance(cls, { name, [field]: ['latte', ''] }),
    );
    expect(errors.map(({ property }) => property)).toContain(field);
  });
});

describe('UpdateCatalogItemDto catalogSectionId', () => {
  it('可以不帶，帶了就要是非空字串', async () => {
    const invalidProperties = async (body: object) =>
      (await validate(plainToInstance(UpdateCatalogItemDto, body))).map(
        ({ property }) => property,
      );

    expect(await invalidProperties({})).toEqual([]);
    expect(await invalidProperties({ catalogSectionId: 'coffee' })).toEqual([]);
    for (const catalogSectionId of [null, '', 1])
      expect(await invalidProperties({ catalogSectionId })).toEqual([
        'catalogSectionId',
      ]);
  });
});

describe('catalog item media', () => {
  const image = (index: number) => ({
    image: `https://images.example.com/catalogMedia/${index}.webp`,
  });
  const images = (length: number) =>
    Array.from({ length }, (_, index) => image(index));

  it.each<new () => object>([CreateCatalogItemDto, UpdateCatalogItemDto])(
    '%o 收 10 張以內不重複的圖片，拒絕 null、非陣列與空網址',
    async (cls) => {
      const invalidProperties = async (media: unknown) =>
        (await validate(plainToInstance(cls, { name, media }))).map(
          ({ property }) => property,
        );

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

  it('影片與模型要帶檔案網址，以網址判斷重複', async () => {
    const invalidProperties = async (media: unknown) =>
      (
        await validate(
          plainToInstance(CreateCatalogItemDto, {
            name,
            catalogSectionId: 'drinks',
            media,
          }),
        )
      ).map(({ property }) => property);
    const video = (url?: unknown) => ({ ...image(0), type: 'video', url });

    for (const media of [
      [{ ...image(0), type: 'image', url: null }],
      [video('a.mp4'), video('b.mp4'), image(0)],
      [{ ...image(0), type: 'model', url: 'a.glb' }],
    ])
      expect(await invalidProperties(media)).toEqual([]);
    for (const media of [
      [video()],
      [video(null)],
      [video('')],
      [video(1)],
      [{ ...image(0), type: 'audio', url: 'a.mp3' }],
      [{ ...image(0), type: null }],
      [video('a.mp4'), { ...video('a.mp4'), ...image(1) }],
    ])
      expect(await invalidProperties(media)).toEqual(['media']);
  });
});
