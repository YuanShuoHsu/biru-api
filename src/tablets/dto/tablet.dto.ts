import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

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
  @ApiProperty({ nullable: true, type: Date })
  lastSeenAt: Date | null;
  @ApiProperty({ nullable: true, type: Date })
  revokedAt: Date | null;
  @ApiProperty({ description: '平板是否已領取裝置憑證' })
  claimed: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class CurrentTabletResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({
    enum: tabletPurposeEnum.enumValues,
    enumName: 'TabletPurpose',
  })
  purpose: TabletPurpose;
  @ApiProperty() organizationSlug: string;
  @ApiProperty() organizationName: string;
  @ApiProperty({
    deprecated: true,
    description: '最大的桌號；桌號不一定連續，改用 tableNumbers',
    nullable: true,
    type: Number,
  })
  dineInTableCount: number | null;
  @ApiProperty({
    description: '可以選的內用桌號，由小到大；空陣列代表不開放內用',
    isArray: true,
    type: Number,
  })
  tableNumbers: number[];
  @ApiProperty({
    description: '以 joinTablet 加入平板 socket room 時帶的 accessToken',
  })
  socketToken: string;
}
