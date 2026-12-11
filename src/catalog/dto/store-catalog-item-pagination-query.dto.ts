import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional, IsString } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const STORE_CATALOG_ITEM_LOCALIZED_FIELDS = [
  'name',
  'description',
  'catalogSectionName',
] as const;
export const STORE_CATALOG_ITEM_NUMBER_FILTER_FIELDS = [
  'suggestedPrice',
  'price',
] as const;
export const STORE_CATALOG_ITEM_ENUM_FILTER_FIELDS = ['availability'] as const;
export const STORE_CATALOG_ITEM_BOOLEAN_FILTER_FIELDS = [
  'exclusive',
  'listed',
  'discontinued',
] as const;
export const STORE_CATALOG_ITEM_DATE_FILTER_FIELDS = [
  'createdAt',
  'updatedAt',
] as const;
const STORE_CATALOG_ITEM_FIELDS = [
  ...STORE_CATALOG_ITEM_LOCALIZED_FIELDS,
  ...STORE_CATALOG_ITEM_NUMBER_FILTER_FIELDS,
  ...STORE_CATALOG_ITEM_ENUM_FILTER_FIELDS,
  ...STORE_CATALOG_ITEM_BOOLEAN_FILTER_FIELDS,
  ...STORE_CATALOG_ITEM_DATE_FILTER_FIELDS,
] as const;

export type StoreCatalogItemField = (typeof STORE_CATALOG_ITEM_FIELDS)[number];

export class StoreCatalogItemPaginationQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  catalogSectionId?: string;

  @ApiPropertyOptional({
    enum: STORE_CATALOG_ITEM_FIELDS,
    enumName: 'StoreCatalogItemFilterField',
  })
  @IsOptional()
  @IsIn(STORE_CATALOG_ITEM_FIELDS)
  filterField?: StoreCatalogItemField;

  @ApiPropertyOptional({
    enum: STORE_CATALOG_ITEM_FIELDS,
    enumName: 'StoreCatalogItemSortField',
  })
  @IsOptional()
  @IsIn(STORE_CATALOG_ITEM_FIELDS)
  sortBy?: StoreCatalogItemField;
}
