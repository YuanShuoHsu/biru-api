import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class HoldLotDto {
  @ApiProperty({ description: '停用原因，自由填寫' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class ResolveHeldLotDto {
  @ApiPropertyOptional({
    description: '處理說明，自由填寫',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}
