import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsISO8601, IsOptional, IsRFC3339 } from 'class-validator';

export class WaitlistStatsQueryDto {
  @ApiProperty({
    description: '統計起始時間（以取號時間計），須帶時區',
    example: '2026-11-01T00:00:00+08:00',
    format: 'date-time',
  })
  @IsRFC3339()
  @IsISO8601({ strict: true })
  since: string;

  @ApiPropertyOptional({
    description: '統計結束時間（不含），須帶時區；預設為現在',
    example: '2026-12-01T00:00:00+08:00',
    format: 'date-time',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  until?: string;
}

export class WaitlistStatsResponseDto {
  @ApiProperty({ description: '期間內取號組數，含仍在進行中的號碼牌' })
  total: number;
  @ApiProperty() seated: number;
  @ApiProperty() noShow: number;
  @ApiProperty({ description: '含顧客取消與店員取消' })
  cancelled: number;
  @ApiProperty({
    description:
      '到下一個營業日仍未處理而自動作廢（全天營業的門市為逾 24 小時）',
  })
  expired: number;
  @ApiPropertyOptional({
    description: '已入座號碼牌從取號到入座的分鐘數中位數，無入座為 null',
  })
  medianWaitMinutes: number | null;
  @ApiProperty({
    description: '依店家時區各小時（0–23）的取號組數',
    type: [Number],
  })
  hourlyTickets: number[];
}
