import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
  OmitType,
} from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  IsEnum,
  IsISO8601,
  IsInt,
  IsNumber,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidateIf,
} from 'class-validator';
import { PICKUP_MAX_LEAD_MINUTES } from '../../common/constants/pickup.js';
import { isValidOpeningHours } from '../../common/utils/opening-hours.js';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

@ValidatorConstraint({ name: 'isOpeningHours' })
export class IsOpeningHours implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isValidOpeningHours(value);
  }

  defaultMessage(): string {
    return '時段格式須為 "Mo-Fr 09:00-12:00,13:00-18:00"';
  }
}

export class PriceSpecificationDto {
  @ApiProperty({ example: '150.00' })
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price: string;

  @ApiPropertyOptional({
    example: '2025-06-01',
    description: '促銷開始日（平台時區，含當天）',
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  validFrom?: string;

  @ApiPropertyOptional({
    example: '2025-06-30',
    description: '促銷結束日（平台時區，含當天）',
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  validThrough?: string;
}

export class QuantitativeValueDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  unitText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  value?: number;
}

// https://www.rfc-editor.org/rfc/rfc7396
export class QuantitativeValuePatchDto {
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  unitText?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @IsNumber()
  @Min(0)
  value?: number | null;
}

export class EligibleQuantityDto {
  @ApiProperty({ description: '最多可買份數', example: 2 })
  @IsInt()
  @Min(1)
  @Max(9999)
  maxValue: number;
}

export class CreateOfferDto {
  @ApiProperty({ example: '150.00' })
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price: string;

  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(itemAvailabilityEnum.enumValues)
  availability?: ItemAvailability;

  @ApiPropertyOptional({
    description:
      '可供應時段，格式同組織營業時間（如 "Mo-Fr 07:00-11:00"）；null 代表全時段供應',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @Validate(IsOpeningHours)
  availableHours?: string | null;

  @ApiPropertyOptional({
    description: '預計準備時間（分鐘）',
    example: 15,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(PICKUP_MAX_LEAD_MINUTES)
  deliveryLeadTimeMinutes?: number | null;

  @ApiPropertyOptional({
    type: QuantitativeValuePatchDto,
    description:
      '當日剩餘庫存數量；更新時只改有帶的欄位，欄位為 null 時移除，整個為 null 時清除',
    nullable: true,
  })
  @IsOptional()
  @Type(() => QuantitativeValuePatchDto)
  @ValidateNested()
  inventoryLevel?: QuantitativeValuePatchDto | null;

  @ApiPropertyOptional({
    description:
      '每日限量；每個營業日開始時（門市前一天打烊到當天開店的中點，沒有打烊空檔時為台灣時間 04:00）把剩餘數量恢復為此數。null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  dailyLimit?: number | null;

  @ApiPropertyOptional({
    type: EligibleQuantityDto,
    description:
      '限購；登入會員以同門市同營業日累計，未登入以每筆訂單計。只有設了每日限量才可設，且不得大於每日限量。null 代表不限購',
    nullable: true,
  })
  @IsOptional()
  @Type(() => EligibleQuantityDto)
  @ValidateNested()
  eligibleQuantity?: EligibleQuantityDto | null;

  @ApiPropertyOptional({ type: PriceSpecificationDto, nullable: true })
  @IsOptional()
  @Type(() => PriceSpecificationDto)
  @ValidateNested()
  priceSpecification?: PriceSpecificationDto | null;
}

export class StorePriceDto {
  @ApiPropertyOptional({
    example: '150.00',
    nullable: true,
    type: String,
    description: '本店售價；null 代表跟隨目錄品項的建議售價與品牌促銷價',
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price?: string | null;
}

export class CreateListingOfferDto extends IntersectionType(
  OmitType(CreateOfferDto, ['price'] as const),
  StorePriceDto,
) {}
