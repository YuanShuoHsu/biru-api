import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateIngredientDto,
  UpdateIngredientDto,
} from './create-ingredient.dto.js';

const valid = {
  name: {
    en: 'Matcha Powder',
    ja: '抹茶パウダー',
    ko: '말차 가루',
    'zh-CN': '抹茶粉',
    'zh-TW': '抹茶粉',
  },
  unitCode: 'GRM',
  price: '950.00',
  eligibleQuantity: '100.000',
  eligibleQuantityUnitCode: 'GRM',
};

const errorsOf = async (fields: object) =>
  (
    await validate(
      plainToInstance(CreateIngredientDto, { ...valid, ...fields }),
    )
  ).map(({ property }) => property);

describe('CreateIngredientDto', () => {
  it.each(['GRM', 'H87'])('accepts unitCode %s', async (unitCode) => {
    expect(await errorsOf({ unitCode })).toEqual([]);
  });

  it.each(['MLT', 'LTR', 'KGM'])(
    'rejects unitCode %s, since stock is weighed in grams or counted',
    async (unitCode) => {
      expect(await errorsOf({ unitCode })).toEqual(['unitCode']);
    },
  );

  it('accepts an approximate weight per piece with its unit, or null to clear both', async () => {
    expect(
      await errorsOf({ pieceUnitText: valid.name, pieceWeight: '55.5' }),
    ).toEqual([]);
    expect(await errorsOf({ pieceUnitText: null, pieceWeight: null })).toEqual(
      [],
    );
  });

  it.each(['0', '-55', '55.1234', '1000000000'])(
    'rejects pieceWeight %s',
    async (pieceWeight) => {
      expect(await errorsOf({ pieceWeight })).toEqual(['pieceWeight']);
    },
  );

  it.each([
    { 'zh-TW': '顆' },
    { ...valid.name, en: ' ' },
    { ...valid.name, en: 'x'.repeat(21) },
  ])('rejects pieceUnitText %o', async (pieceUnitText) => {
    expect(await errorsOf({ pieceUnitText })).toEqual(['pieceUnitText']);
  });

  it.each(['0', '950', '950.5', '99999999.99'])(
    'accepts price %s',
    async (price) => {
      expect(await errorsOf({ price })).toEqual([]);
    },
  );

  it.each(['100000000', '1.234', '-1', '+1'])(
    'rejects price %s, which numeric(10,2) cannot hold or is negative',
    async (price) => {
      expect(await errorsOf({ price })).toEqual(['price']);
    },
  );

  it.each(['0.001', '100', '999999999.999'])(
    'accepts eligibleQuantity %s',
    async (eligibleQuantity) => {
      expect(await errorsOf({ eligibleQuantity })).toEqual([]);
    },
  );

  it.each(['0', '0.000', '-1', '1000000000', '1.2345', '+1'])(
    'rejects eligibleQuantity %s, which is not positive or numeric(12,3) cannot hold',
    async (eligibleQuantity) => {
      expect(await errorsOf({ eligibleQuantity })).toEqual([
        'eligibleQuantity',
      ]);
    },
  );

  it.each(['0', '100.000', '999999999.999'])(
    'accepts lowStockThreshold %s',
    async (lowStockThreshold) => {
      expect(await errorsOf({ lowStockThreshold })).toEqual([]);
    },
  );

  it.each(['-1', '1000000000', '1.2345', '+1'])(
    'rejects lowStockThreshold %s',
    async (lowStockThreshold) => {
      expect(await errorsOf({ lowStockThreshold })).toEqual([
        'lowStockThreshold',
      ]);
    },
  );

  it.each(['0', '500.000', '999999999.999'])(
    'accepts inventoryLevel %s',
    async (inventoryLevel) => {
      expect(await errorsOf({ inventoryLevel })).toEqual([]);
    },
  );

  it.each(['1000000000', '1.2345', '+1'])(
    'rejects inventoryLevel %s, which numeric(12,3) cannot hold',
    async (inventoryLevel) => {
      expect(await errorsOf({ inventoryLevel })).toEqual(['inventoryLevel']);
    },
  );

  it.each(['-5', '-0.001', '-999999999.999'])(
    'rejects inventoryLevel %s, since an opening count cannot be negative',
    async (inventoryLevel) => {
      expect(await errorsOf({ inventoryLevel })).toEqual(['inventoryLevel']);
    },
  );
});

describe('CreateIngredientDto recipeId', () => {
  const sourced = {
    name: valid.name,
    recipeId: 'sauce',
    unitCode: 'GRM',
  };

  const sourcedErrorsOf = async (
    dto: typeof CreateIngredientDto | typeof UpdateIngredientDto,
    fields: object,
  ) =>
    (await validate(plainToInstance(dto, { ...sourced, ...fields }))).map(
      ({ property }) => property,
    );

  it('有來源食譜時不必帶包裝與價錢', async () => {
    expect(await sourcedErrorsOf(CreateIngredientDto, {})).toEqual([]);
  });

  it('沒有來源食譜時包裝與價錢仍必填', async () => {
    expect(
      await sourcedErrorsOf(CreateIngredientDto, { recipeId: undefined }),
    ).toEqual(['price', 'eligibleQuantity', 'eligibleQuantityUnitCode']);
  });

  it('拒絕空字串的來源食譜', async () => {
    expect(
      await sourcedErrorsOf(CreateIngredientDto, { recipeId: '' }),
    ).toContain('recipeId');
  });

  it('清掉來源食譜時可以同時帶價錢', async () => {
    expect(
      await sourcedErrorsOf(UpdateIngredientDto, {
        recipeId: null,
        price: '950.00',
      }),
    ).toEqual([]);
  });
});

describe('CreateIngredientDto shelfLifeDays', () => {
  const errorsOf = async (shelfLifeDays: unknown) =>
    (
      await validate(plainToInstance(UpdateIngredientDto, { shelfLifeDays }))
    ).map(({ property }) => property);

  it.each([1, 3650, null])('accepts %s', async (shelfLifeDays) => {
    expect(await errorsOf(shelfLifeDays)).toEqual([]);
  });

  it.each([0, 3651, 1.5, '3'])('rejects %s', async (shelfLifeDays) => {
    expect(await errorsOf(shelfLifeDays)).toEqual(['shelfLifeDays']);
  });
});

describe('CreateIngredientDto openedShelfLifeDays', () => {
  const errorsOf = async (openedShelfLifeDays: unknown) =>
    (
      await validate(
        plainToInstance(UpdateIngredientDto, { openedShelfLifeDays }),
      )
    ).map(({ property }) => property);

  it.each([1, 3650, null])('accepts %s', async (openedShelfLifeDays) => {
    expect(await errorsOf(openedShelfLifeDays)).toEqual([]);
  });

  it.each([0, 3651, 1.5, '3'])('rejects %s', async (openedShelfLifeDays) => {
    expect(await errorsOf(openedShelfLifeDays)).toEqual([
      'openedShelfLifeDays',
    ]);
  });
});

describe('CreateIngredientDto labels', () => {
  const errorsOf = async (fields: object) =>
    (await validate(plainToInstance(UpdateIngredientDto, fields))).map(
      ({ property }) => property,
    );

  it.each([
    { animalOrigins: { pork: ['US'] } },
    { animalOrigins: { pork: ['US', 'CA'], beef: ['AU'] } },
    { animalOrigins: null },
    { allergens: ['Milk', 'Gluten'] },
    { allergens: [] },
    { geneticallyModified: true, containsMeat: true, containsEgg: false },
  ])('accepts %j', async (fields) => {
    expect(await errorsOf(fields)).toEqual([]);
  });

  it.each([
    ['小寫的國家代碼', { pork: ['us'] }],
    ['不是國家的代碼', { pork: ['ZZ'] }],
    ['歐盟不是國家', { beef: ['EU'] }],
    ['重複的國家', { pork: ['US', 'US'] }],
    ['空的產地清單', { beef: [] }],
    ['產地不是陣列', { pork: 'US' }],
  ])('rejects %s', async (_, animalOrigins) => {
    expect(await errorsOf({ animalOrigins })).toEqual(['animalOrigins']);
  });

  it.each([[['Pork']], [['Milk', 'Milk']], [null], ['Milk']])(
    'rejects allergens %j',
    async (allergens) => {
      expect(await errorsOf({ allergens })).toEqual(['allergens']);
    },
  );

  it.each(['geneticallyModified', 'containsFivePungent', 'labelsConfirmed'])(
    'rejects null %s',
    async (field) => {
      expect(await errorsOf({ [field]: null })).toEqual([field]);
    },
  );
});
