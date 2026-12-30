import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import {
  partnerCommissionTypeEnum,
  type PartnerCommissionType,
} from '../../db/schema/partners.js';

export class CreatePartnerCommissionPlanDto {
  @ApiProperty()
  @IsString()
  @MaxLength(100)
  @Transform(trim)
  @IsNotEmpty()
  name: string;

  @ApiProperty({
    enum: partnerCommissionTypeEnum.enumValues,
    enumName: 'PartnerCommissionType',
  })
  @IsEnum(partnerCommissionTypeEnum.enumValues)
  commissionType: PartnerCommissionType;

  @ApiProperty({
    description:
      'fixed: 每單金額，整數新臺幣；percentage: 實收金額的百分比（0 ≤ value ≤ 100）。0 = 只追蹤成效',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999)
  commissionValue: number;

  @ApiPropertyOptional({
    description: '新客訂單的分潤，計算方式相同；null = 和其他訂單一樣',
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999)
  newCustomerCommissionValue?: number | null;
}

export class UpdatePartnerCommissionPlanDto extends PartialType(
  CreatePartnerCommissionPlanDto,
  { skipNullProperties: false },
) {}

export class PartnerCommissionPlanDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({
    enum: partnerCommissionTypeEnum.enumValues,
    enumName: 'PartnerCommissionType',
  })
  commissionType: PartnerCommissionType;
  @ApiProperty() commissionValue: string;
  @ApiProperty({ description: 'fixed 金額的幣別', example: 'TWD' })
  currency: string;
  @ApiProperty({
    description: 'null = 和其他訂單一樣',
    nullable: true,
    type: String,
  })
  newCustomerCommissionValue: string | null;
  @ApiProperty({ description: '套用這個方案的合作對象數；大於 0 時不能刪除' })
  partnerCount: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}
