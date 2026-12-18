import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import {
  tabletPurposeEnum,
  type TabletPurpose,
} from '../../db/schema/tablets.js';

export class TabletPairingResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '在平板上顯示，由門市擁有者在後台輸入' })
  code: string;
  @ApiProperty({ description: '只交給這台平板，輪詢時帶上' })
  pollSecret: string;
  @ApiProperty() expiresAt: Date;
  @ApiProperty({ description: '輪詢間隔秒數' })
  interval: number;
  @ApiProperty({ description: '後台綁定網址的 QR code（SVG）' })
  qrSvg: string;
}

export class PollTabletPairingDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  pollSecret: string;
}

export const tabletPairingStatuses = ['pending', 'approved'] as const;

export type TabletPairingStatus = (typeof tabletPairingStatuses)[number];

export class TabletPairingPollResponseDto {
  @ApiProperty({
    enum: tabletPairingStatuses,
    enumName: 'TabletPairingStatus',
  })
  status: TabletPairingStatus;
  @ApiPropertyOptional() organizationSlug?: string;
  @ApiPropertyOptional({
    enum: tabletPurposeEnum.enumValues,
    enumName: 'TabletPurpose',
  })
  purpose?: TabletPurpose;
  @ApiPropertyOptional() name?: string;
}
