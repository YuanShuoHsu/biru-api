import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  IsISO8601,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class CreateIngredientBatchDto {
  @ApiProperty({
    example: '2300.000',
    description: '這批實際產出的數量，單位為食材的 unitCode',
  })
  @Matches(/^(?=.*[1-9])\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  quantity: string;

  @ApiPropertyOptional({
    example: '2026-12-08',
    description:
      '這批的到期日（YYYY-MM-DD，台灣日期）；省略時取「來源食譜的 shelfLifeDays 從製作日推算」與「這批扣用的原料批次最早到期日」中較早者，兩者皆無則不記到期日',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  expiresOn?: string;

  @ApiPropertyOptional({ description: '異動原因，自由填寫' })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}
