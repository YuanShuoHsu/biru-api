import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsRFC3339,
  IsString,
  Max,
  Min,
  Validate,
  ValidateIf,
} from 'class-validator';

import {
  IsCompleteLocalizedText,
  IsLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  couponDiscountTypeEnum,
  type CouponDiscountType,
} from '../../db/schema/coupons.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { IsOpeningHours } from '../../menus/dto/create-offer.dto.js';

export class CreatePromotionDto {
  @ApiProperty({
    description: '顧客看得到的名稱',
    type: LocalizedTextDto,
    example: { 'zh-TW': '下午茶 9 折', en: '10% off afternoon tea' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiProperty({
    enum: couponDiscountTypeEnum.enumValues,
    enumName: 'CouponDiscountType',
  })
  @IsEnum(couponDiscountTypeEnum.enumValues)
  discountType: CouponDiscountType;

  @ApiProperty({
    description:
      'fixed: 每份折抵金額，整數，幣別由適用門市決定；percentage: 折扣百分比（0 < value ≤ 100，10 = 9 折）',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999)
  discountValue: number;

  @ApiPropertyOptional({
    description: '只有登入的會員才套用；未帶為所有人',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isMemberOnly?: boolean;

  @ApiPropertyOptional({
    description: '適用門市；null 或空陣列 = 全部門市',
    nullable: true,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  applicableOrganizationIds?: string[] | null;

  @ApiPropertyOptional({
    description:
      '適用的目錄品項 id；和 catalogSectionIds 至少要有一個。單店獨家的品項只能用在只適用該門市的促銷',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  catalogItemIds?: string[];

  @ApiPropertyOptional({
    description:
      '適用的目錄分類 id，含下層分類；單店獨家的分類只能用在只適用該門市的促銷',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  catalogSectionIds?: string[];

  @ApiPropertyOptional({
    description:
      '每週重複的時段，以下單時間判斷，格式同門市營業時間（如 "Mo-Fr 14:00-17:00"）；null = 不限時段',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @Validate(IsOpeningHours)
  availableHours?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  validFrom?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  validThrough?: string | null;

  @ApiPropertyOptional({ description: '未帶為啟用' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePromotionDto extends PartialType(CreatePromotionDto, {
  skipNullProperties: false,
}) {}
