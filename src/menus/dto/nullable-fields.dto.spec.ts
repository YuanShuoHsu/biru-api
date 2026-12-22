import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Controller, Get } from '@nestjs/common';
import {
  ApiExtraModels,
  DocumentBuilder,
  SwaggerModule,
} from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { CatalogItemResponseDto } from '../../catalog/dto/catalog-item-response.dto.js';
import { CatalogModifierResponseDto } from '../../catalog/dto/catalog-modifier-response.dto.js';

import { CreateOfferDto } from './create-offer.dto.js';
import { UpdateCatalogItemDto } from '../../catalog/dto/update-catalog-item.dto.js';
import { UpdateCatalogSectionDto } from '../../catalog/dto/update-catalog-section.dto.js';
import { UpdateMenuDto } from './update-menu.dto.js';
import { UpdateOfferDto } from './update-offer.dto.js';
import { UpdateCatalogModifierDto } from '../../catalog/dto/update-catalog-modifier.dto.js';
import { CreateCatalogModifierDto } from '../../catalog/dto/create-catalog-modifier.dto.js';

const errorsOf = async (cls: new () => object, fields: object) =>
  (await validate(plainToInstance(cls, fields))).map(
    ({ property }) => property,
  );

@Controller()
@ApiExtraModels(
  CatalogItemResponseDto,
  CatalogModifierResponseDto,
  CreateCatalogModifierDto,
  CreateOfferDto,
  UpdateMenuDto,
  UpdateCatalogItemDto,
  UpdateCatalogSectionDto,
  UpdateCatalogModifierDto,
)
class NullableFieldsController {
  @Get()
  find() {}
}

const schemasOf = async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [NullableFieldsController],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  const schemas =
    SwaggerModule.createDocument(app, new DocumentBuilder().build()).components
      ?.schemas ?? {};
  await app.close();
  return schemas as Record<
    string,
    { properties: Record<string, { nullable?: boolean }> }
  >;
};

describe('menu DTO fields cleared with null', () => {
  let schemas: Awaited<ReturnType<typeof schemasOf>>;

  beforeAll(async () => {
    schemas = await schemasOf();
  });

  it.each([
    [UpdateMenuDto, { image: null }],
    [UpdateCatalogSectionDto, { image: null }],
    [UpdateCatalogItemDto, { image: null }],
    [
      UpdateOfferDto,
      {
        availableHours: null,
        deliveryLeadTimeMinutes: null,
        inventoryLevel: null,
        eligibleQuantity: null,
        priceSpecification: null,
      },
    ],
    [UpdateCatalogModifierDto, { priceAdjustment: null }],
  ] as const)('%o accepts null', async (cls, fields) => {
    expect(await errorsOf(cls, fields)).toEqual([]);
  });

  it.each([UpdateMenuDto, UpdateCatalogSectionDto, UpdateCatalogItemDto])(
    '%o rejects an image that is not an image data URL',
    async (cls) => {
      expect(
        await errorsOf(cls, { image: 'data:image/svg+xml;base64,PHN2Zz4=' }),
      ).toEqual(['image']);
    },
  );

  it.each([
    [UpdateMenuDto, 'image'],
    [UpdateCatalogSectionDto, 'image'],
    [UpdateCatalogItemDto, 'image'],
    [CreateOfferDto, 'availableHours'],
    [CreateOfferDto, 'deliveryLeadTimeMinutes'],
    [CreateOfferDto, 'inventoryLevel'],
    [CreateOfferDto, 'eligibleQuantity'],
    [CreateOfferDto, 'priceSpecification'],
    [CreateCatalogModifierDto, 'priceAdjustment'],
    [UpdateCatalogModifierDto, 'priceAdjustment'],
    [CreateCatalogModifierDto, 'image'],
    [UpdateCatalogModifierDto, 'image'],
  ] as const)('%o.%s is documented as nullable', (cls, property) => {
    expect(schemas[cls.name].properties[property].nullable).toBe(true);
  });

  it.each([
    [CatalogItemResponseDto, 'name'],
    [CatalogModifierResponseDto, 'displayName'],
  ] as const)('%o.%s is not documented as nullable', (cls, property) => {
    expect(schemas[cls.name].properties[property].nullable).toBeFalsy();
  });
});
