import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import {
  tabletPurposeEnum,
  type TabletPurpose,
} from '../../db/schema/tablets.js';

export class CreateTabletDto {
  @ApiProperty({ example: 'ABCD2345', description: '平板上顯示的綁定代碼' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: '櫃台點餐平板' })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @ApiProperty({
    enum: tabletPurposeEnum.enumValues,
    enumName: 'TabletPurpose',
  })
  @IsIn(tabletPurposeEnum.enumValues)
  purpose: TabletPurpose;
}

export class TabletResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({
    enum: tabletPurposeEnum.enumValues,
    enumName: 'TabletPurpose',
  })
  purpose: TabletPurpose;
  @ApiPropertyOptional({ nullable: true, type: Date })
  lastSeenAt: Date | null;
  @ApiPropertyOptional({ nullable: true, type: Date })
  revokedAt: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}
