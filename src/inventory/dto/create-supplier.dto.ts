import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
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
import { trim } from '../../common/utils/trim.js';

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
