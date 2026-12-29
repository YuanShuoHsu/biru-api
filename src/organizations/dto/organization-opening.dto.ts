import { ApiProperty } from '@nestjs/swagger';

import { IsBoolean, IsISO8601, Matches, ValidateIf } from 'class-validator';

import { DATE_PATTERN } from './special-hours.dto.js';

export class UpdateOrganizationOpeningDto {
  @ApiProperty({ description: '尚未開幕；false 代表已在營業' })
  @IsBoolean()
  comingSoon: boolean;

  @ApiProperty({
    description: '開幕日（平台時區）；null 代表未定，前台顯示「即將開幕」',
    example: '2027-03-01',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  openingDate: string | null;
}
