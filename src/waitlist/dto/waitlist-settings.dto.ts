import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  UpdateWaitlistGroupDto,
  WaitlistGroupDto,
} from './waitlist-group.dto.js';

export class UpdateWaitlistSettingsDto {
  @ApiProperty({ description: '打烊前幾分鐘停止顧客自助取號', example: 60 })
  @IsInt()
  @Min(0)
  @Max(240)
  cutoffMinutes: number;

  @ApiProperty()
  @IsBoolean()
  enabled: boolean;

  @ApiProperty({ type: [UpdateWaitlistGroupDto] })
  @IsArray()
  @ArrayMaxSize(26)
  @ValidateNested({ each: true })
  @Type(() => UpdateWaitlistGroupDto)
  groups: UpdateWaitlistGroupDto[];

  @ApiPropertyOptional({
    deprecated: true,
    description: '已停用，送出的值會被忽略',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  graceMinutes?: number;

  @ApiPropertyOptional({
    deprecated: true,
    description: '已停用，送出的值會被忽略',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  holdMinutes?: number;
}

export class WaitlistSettingsResponseDto {
  @ApiProperty({ description: '打烊前幾分鐘停止顧客自助取號' })
  cutoffMinutes: number;
  @ApiProperty() enabled: boolean;
  @ApiProperty({ type: [WaitlistGroupDto] }) groups: WaitlistGroupDto[];
  @ApiProperty({ deprecated: true, description: '已停用，固定為 0' })
  graceMinutes: number;
  @ApiProperty({
    deprecated: true,
    description: '已停用，固定為未保留時的叫號後保留分鐘數',
  })
  holdMinutes: number;
}
