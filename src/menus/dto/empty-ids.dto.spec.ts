import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateMenuItemListingDto,
  UpdateCatalogSectionSettingsDto,
} from './store-listing.dto.js';
import { UpdateMenuItemListingDto } from './update-menu-item-listing.dto.js';

const errorsOf = async (cls: new () => object, fields: object) =>
  (await validate(plainToInstance(cls, fields))).map(
    ({ property }) => property,
  );

describe('menu DTO foreign key ids', () => {
  it.each([
    [CreateMenuItemListingDto, 'catalogItemId'],
    [CreateMenuItemListingDto, 'kitchenStationId'],
    [UpdateMenuItemListingDto, 'kitchenStationId'],
    [UpdateCatalogSectionSettingsDto, 'kitchenStationId'],
  ] as const)('%o rejects an empty %s', async (cls, field) => {
    expect(await errorsOf(cls, { [field]: '' })).toContain(field);
  });

  it.each([
    [UpdateMenuItemListingDto, 'kitchenStationId'],
    [UpdateCatalogSectionSettingsDto, 'kitchenStationId'],
  ] as const)('%o still clears %s with null', async (cls, field) => {
    expect(await errorsOf(cls, { [field]: null })).toEqual([]);
  });
});
