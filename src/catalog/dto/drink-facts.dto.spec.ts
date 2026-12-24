import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateCatalogItemDto } from './update-catalog-item.dto.js';

const invalidFieldsOf = async (fields: object) =>
  (await validate(plainToInstance(UpdateCatalogItemDto, fields))).map(
    ({ property }) => property,
  );

const regular = {
  cupSize: '12oz',
  caffeineMaxMg: 234,
  sugarMaxG: 39,
  caloriesMaxKcal: 298,
};

describe('drinkFacts', () => {
  it.each([
    [[]],
    [[regular, { ...regular, cupSize: '16oz' }]],
    [[{ ...regular, caffeineMaxMg: 0, sugarMaxG: null }]],
  ])('接受 %j', async (drinkFacts) => {
    expect(await invalidFieldsOf({ drinkFacts })).toEqual([]);
  });

  it.each([
    [null],
    [[regular, regular]],
    [[{ ...regular, cupSize: '20oz' }]],
    [[{ ...regular, caffeineMaxMg: -1 }]],
    [[{ ...regular, sugarMaxG: 3.5 }]],
    [[{ ...regular, caloriesMaxKcal: '298' }]],
    [[{ ...regular, caloriesMaxKcal: undefined }]],
  ])('擋下 %j', async (drinkFacts) => {
    expect(await invalidFieldsOf({ drinkFacts })).toEqual(['drinkFacts']);
  });
});

describe('ingredientOrigins', () => {
  it.each([[null], [{ tea: ['LK'] }], [{ coffee: ['CO', 'BR'], tea: ['JP'] }]])(
    '接受 %j',
    async (ingredientOrigins) => {
      expect(await invalidFieldsOf({ ingredientOrigins })).toEqual([]);
    },
  );

  it.each([
    [{ tea: [] }],
    [{ tea: ['JP', 'JP'] }],
    [{ coffee: ['br'] }],
    [{ coffee: ['XK'] }],
    [['BR']],
  ])('擋下 %j', async (ingredientOrigins) => {
    expect(await invalidFieldsOf({ ingredientOrigins })).toEqual([
      'ingredientOrigins',
    ]);
  });
});
