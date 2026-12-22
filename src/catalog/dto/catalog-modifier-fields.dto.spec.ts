import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateCatalogModifierDto } from './create-catalog-modifier.dto.js';
import { UpdateCatalogModifierDto } from './update-catalog-modifier.dto.js';

const displayName = {
  en: 'Pearls',
  ja: 'タピオカ',
  ko: '펄',
  'zh-CN': '珍珠',
  'zh-TW': '珍珠',
};

const errorsOf = async (
  dto: typeof CreateCatalogModifierDto | typeof UpdateCatalogModifierDto,
  priceAdjustment: string | null,
) =>
  (await validate(plainToInstance(dto, { displayName, priceAdjustment }))).map(
    ({ property }) => property,
  );

const imageErrorsOf = async (
  dto: typeof CreateCatalogModifierDto | typeof UpdateCatalogModifierDto,
  image: string | null,
) =>
  (await validate(plainToInstance(dto, { displayName, image }))).map(
    ({ property }) => property,
  );

describe.each([CreateCatalogModifierDto, UpdateCatalogModifierDto])(
  '%o',
  (dto) => {
    it.each([
      'data:image/png;base64,iVBORw0KGgo=',
      'https://images.example.com/modifier/0123456789abcdef.png',
      null,
    ])('accepts image %s', async (image) => {
      expect(await imageErrorsOf(dto, image)).toEqual([]);
    });

    it.each([
      'data:image/svg+xml;base64,PHN2Zz4=',
      'http://example.com/boba.png',
      'boba',
    ])(
      'rejects image %s, which is neither an image data URL nor an https URL',
      async (image) => {
        expect(await imageErrorsOf(dto, image)).toEqual(['image']);
      },
    );

    it.each(['0', '10', '10.5', '10.00', '99999999.99', null])(
      'accepts priceAdjustment %s',
      async (priceAdjustment) => {
        expect(await errorsOf(dto, priceAdjustment)).toEqual([]);
      },
    );

    it.each(['100000000', '1.234', '-5', '1e5', ''])(
      'rejects priceAdjustment %s, which numeric(10,2) or a surcharge cannot hold',
      async (priceAdjustment) => {
        expect(await errorsOf(dto, priceAdjustment)).toEqual([
          'priceAdjustment',
        ]);
      },
    );
  },
);
