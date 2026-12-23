import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class CreateInventoryTransactionDto {
  @ApiProperty({
    example: '500.000',
    description: '清點後的現有數量；異動量由系統與帳上數量相減求得',
  })
  @Matches(/^\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  inventoryLevel: string;

  @ApiPropertyOptional({ description: '異動原因，自由填寫' })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}
