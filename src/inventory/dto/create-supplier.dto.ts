import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsNotEmpty,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { IsBusinessNumber } from '../../common/decorators/is-business-number.decorator.js';
import { trim } from '../../common/utils/trim.js';
import {
  paymentTermsEnum,
  type PaymentTerms,
} from '../../db/schema/inventory.js';

export class CreateSupplierDto {
  @ApiProperty({ example: '全國食材廣場' })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  telephone?: string | null;

  @ApiPropertyOptional({ description: '採購單寄送的對象' })
  @IsOptional()
  @IsEmail()
  email?: string | null;

  @ApiPropertyOptional({ description: '叫貨到送達的天數' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  leadDays?: number | null;

  @ApiPropertyOptional({
    default: false,
    description:
      '這家開立統一發票給本店：進價的 5% 營業稅可扣抵，損益平衡以未稅成本計算',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  uniformInvoice?: boolean;

  @ApiPropertyOptional({
    description: '統一編號（8 位數字，須通過檢查碼）',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsBusinessNumber()
  taxId?: string | null;

  @ApiPropertyOptional({
    enum: paymentTermsEnum.enumValues,
    enumName: 'PaymentTerms',
    description:
      '付款條件：到貨付款、到貨後固定天數、月結（次月起算 paymentTermDays 天，每 30 天算一個月底）；後兩者須一起填 paymentTermDays',
    nullable: true,
  })
  @IsOptional()
  @IsIn(paymentTermsEnum.enumValues)
  paymentTerms?: PaymentTerms | null;

  @ApiPropertyOptional({
    description: '付款天數；與 paymentTerms 一起送出',
    nullable: true,
    type: Number,
  })
  @ValidateIf(
    ({ paymentTerms }: CreateSupplierDto, value) =>
      value != null ||
      paymentTerms === 'netDays' ||
      paymentTerms === 'monthEnd',
  )
  @IsInt()
  @Min(0)
  @Max(365)
  paymentTermDays?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description:
      '由這家供應的食材；一個食材只屬於一家供應商，選入原本屬於別家的食材會改綁到這家',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  ingredientIds?: string[];
}

export class UpdateSupplierDto extends PartialType(CreateSupplierDto, {
  skipNullProperties: false,
}) {}
