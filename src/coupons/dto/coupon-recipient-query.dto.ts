import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const COUPON_RECIPIENT_STRING_FILTER_FIELDS = [
  'userEmail',
  'grantedByEmail',
] as const;
export const COUPON_RECIPIENT_ENUM_FILTER_FIELDS = ['source'] as const;
export const COUPON_RECIPIENT_DATE_FILTER_FIELDS = ['createdAt'] as const;
const COUPON_RECIPIENT_CUSTOM_FILTER_FIELDS = ['usedAt'] as const;
const COUPON_RECIPIENT_ALL_FILTER_FIELDS = [
  ...COUPON_RECIPIENT_STRING_FILTER_FIELDS,
  ...COUPON_RECIPIENT_ENUM_FILTER_FIELDS,
  ...COUPON_RECIPIENT_DATE_FILTER_FIELDS,
  ...COUPON_RECIPIENT_CUSTOM_FILTER_FIELDS,
] as const;

type CouponRecipientFilterField =
  (typeof COUPON_RECIPIENT_ALL_FILTER_FIELDS)[number];

const COUPON_RECIPIENT_SORT_FIELDS = [
  'userEmail',
  'source',
  'grantedByEmail',
  'createdAt',
  'usedAt',
] as const;

type CouponRecipientSortField = (typeof COUPON_RECIPIENT_SORT_FIELDS)[number];

export class CouponRecipientQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: COUPON_RECIPIENT_ALL_FILTER_FIELDS,
    enumName: 'CouponRecipientFilterField',
  })
  @IsOptional()
  @IsIn(COUPON_RECIPIENT_ALL_FILTER_FIELDS)
  filterField?: CouponRecipientFilterField;

  @ApiPropertyOptional({
    enum: COUPON_RECIPIENT_SORT_FIELDS,
    enumName: 'CouponRecipientSortField',
  })
  @IsOptional()
  @IsIn(COUPON_RECIPIENT_SORT_FIELDS)
  sortBy?: CouponRecipientSortField;
}
