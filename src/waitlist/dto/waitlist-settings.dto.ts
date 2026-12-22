import { ApiProperty } from '@nestjs/swagger';

import { WaitlistGroupDto } from './waitlist-group.dto.js';

export class WaitlistSettingsResponseDto {
  @ApiProperty({ description: '打烊前幾分鐘停止顧客自助取號' })
  cutoffMinutes: number;
  @ApiProperty() enabled: boolean;
  @ApiProperty({ type: [WaitlistGroupDto] }) groups: WaitlistGroupDto[];
}
