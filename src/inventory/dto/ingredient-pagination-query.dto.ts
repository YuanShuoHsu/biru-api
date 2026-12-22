import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const INGREDIENT_STRING_FILTER_FIELDS = [
  'name',
  'brand',
  'supplierName',
  'note',
] as const;
export const INGREDIENT_ENUM_FILTER_FIELDS = ['unitCode'] as const;
export const INGREDIENT_NUMBER_FILTER_FIELDS = [
  'inventoryLevel',
  'lowStockThreshold',
] as const;
export const INGREDIENT_DATE_FILTER_FIELDS = [
  'createdAt',
  'updatedAt',
] as const;
const INGREDIENT_ALL_FILTER_FIELDS = [
  ...INGREDIENT_STRING_FILTER_FIELDS,
  ...INGREDIENT_ENUM_FILTER_FIELDS,
  ...INGREDIENT_NUMBER_FILTER_FIELDS,
  ...INGREDIENT_DATE_FILTER_FIELDS,
] as const;

type IngredientFilterField = (typeof INGREDIENT_ALL_FILTER_FIELDS)[number];

const INGREDIENT_SORT_ONLY_FIELDS = [
  'price',
  'eligibleQuantity',
  'unitPrice',
] as const;

const INGREDIENT_SORT_FIELDS = [
  ...INGREDIENT_ALL_FILTER_FIELDS,
  ...INGREDIENT_SORT_ONLY_FIELDS,
] as const;

type IngredientSortField = (typeof INGREDIENT_SORT_FIELDS)[number];

export class IngredientPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: INGREDIENT_ALL_FILTER_FIELDS,
    enumName: 'IngredientFilterField',
  })
  @IsOptional()
  @IsIn(INGREDIENT_ALL_FILTER_FIELDS)
  filterField?: IngredientFilterField;

  @ApiPropertyOptional({
    enum: INGREDIENT_SORT_FIELDS,
    enumName: 'IngredientSortField',
  })
  @IsOptional()
  @IsIn(INGREDIENT_SORT_FIELDS)
  sortBy?: IngredientSortField;

  @ApiPropertyOptional({
    description: '只列出庫存小於等於低庫存門檻的食材',
    enum: ['true'],
  })
  @IsOptional()
  @IsIn(['true'])
  lowStock?: 'true';

  @ApiPropertyOptional({
    description: '只列出還沒確認標示的食材',
    enum: ['true'],
  })
  @IsOptional()
  @IsIn(['true'])
  labelsMissing?: 'true';
}
