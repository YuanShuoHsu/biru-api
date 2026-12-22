import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCatalogItemComboGroupDto } from './create-catalog-item-combo-group.dto.js';
import { UpdateCatalogItemComboGroupDto } from './update-catalog-item-combo-group.dto.js';

const valid = {
  displayName: {
    en: 'Drink',
    ja: 'ドリンク',
    ko: '음료',
    'zh-CN': '饮品',
    'zh-TW': '飲品',
  },
  choices: [
    { catalogItemId: 'latte', priceAdjustment: '10' },
    { catalogSectionId: 'latte' },
  ],
};

const invalidProperties = async (
  cls: new () => object,
  value: Record<string, unknown>,
) =>
  (await validate(plainToInstance(cls, value))).map(({ property }) => property);

describe('catalog item combo group', () => {
  it('建立時必填名稱與選項，更新時都可省略', async () => {
    expect(
      await invalidProperties(CreateCatalogItemComboGroupDto, valid),
    ).toEqual([]);
    expect(await invalidProperties(CreateCatalogItemComboGroupDto, {})).toEqual(
      ['choices', 'displayName'],
    );
    expect(await invalidProperties(UpdateCatalogItemComboGroupDto, {})).toEqual(
      [],
    );
  });

  it.each([CreateCatalogItemComboGroupDto, UpdateCatalogItemComboGroupDto])(
    '%p 拒絕 null 或超出範圍的數量、負的金額、空的或重複的選項',
    async (cls) => {
      for (const [property, value] of [
        ['minSelectionCount', null],
        ['minSelectionCount', -1],
        ['maxSelectionCount', null],
        ['maxSelectionCount', 0],
        ['maxSelectionCount', 100],
        ['includedPrice', '-1'],
        ['choices', null],
        ['choices', []],
        ['choices', [{ catalogItemId: 'latte', priceAdjustment: '-1' }]],
        [
          'choices',
          [
            { catalogItemId: 'latte' },
            { catalogItemId: 'latte', priceAdjustment: '10' },
          ],
        ],
        [
          'choices',
          Array.from({ length: 101 }, (_, index) => ({
            catalogItemId: `item-${index}`,
          })),
        ],
      ] as const)
        expect(
          await invalidProperties(cls, { ...valid, [property]: value }),
        ).toEqual([property]);
    },
  );
});
