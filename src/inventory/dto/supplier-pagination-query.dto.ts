import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const SUPPLIER_STRING_FILTER_FIELDS = [
  'name',
  'telephone',
  'email',
  'url',
  'note',
  'taxId',
] as const;
export const SUPPLIER_NUMBER_FILTER_FIELDS = ['leadDays'] as const;
export const SUPPLIER_ENUM_FILTER_FIELDS = ['paymentTerms'] as const;
export const SUPPLIER_BOOLEAN_FILTER_FIELDS = ['uniformInvoice'] as const;
export const SUPPLIER_DATE_FILTER_FIELDS = ['createdAt', 'updatedAt'] as const;
const SUPPLIER_ALL_FILTER_FIELDS = [
  ...SUPPLIER_STRING_FILTER_FIELDS,
  ...SUPPLIER_NUMBER_FILTER_FIELDS,
  ...SUPPLIER_ENUM_FILTER_FIELDS,
  ...SUPPLIER_BOOLEAN_FILTER_FIELDS,
  ...SUPPLIER_DATE_FILTER_FIELDS,
] as const;

type SupplierFilterField = (typeof SUPPLIER_ALL_FILTER_FIELDS)[number];

const SUPPLIER_SORT_FIELDS = SUPPLIER_ALL_FILTER_FIELDS;

type SupplierSortField = (typeof SUPPLIER_SORT_FIELDS)[number];

export class SupplierPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: SUPPLIER_ALL_FILTER_FIELDS,
    enumName: 'SupplierFilterField',
  })
  @IsOptional()
  @IsIn(SUPPLIER_ALL_FILTER_FIELDS)
  filterField?: SupplierFilterField;

  @ApiPropertyOptional({
    enum: SUPPLIER_SORT_FIELDS,
    enumName: 'SupplierSortField',
  })
  @IsOptional()
  @IsIn(SUPPLIER_SORT_FIELDS)
  sortBy?: SupplierSortField;
}
