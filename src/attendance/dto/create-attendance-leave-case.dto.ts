import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsRFC3339,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trim } from '../../common/utils/trim.js';

export class CreateAttendanceLeaveCaseDto {
  @IsOptional() @IsUUID() childId?: string;
  @IsOptional() @IsBoolean() earlyParentalAgreed?: boolean;
  @IsUUID() employeeId: string;
  @IsUUID() leaveTypeId: string;
  @ApiPropertyOptional({
    description: '育兒留職停薪和育兒假以子女區分，其他事件假必填',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;
  @ApiPropertyOptional({
    description: '育兒留職停薪和育兒假取子女出生日，其他事件假必填',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  eventDate?: string;
  @IsRFC3339() @IsISO8601({ strict: true }) startsAt: string;
  @ApiPropertyOptional({
    description:
      '產假、流產假由開始日加法定天數推得，育兒假到子女滿 9 歲，其他假別必填',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  endsAt?: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(1000) reason: string;
  @IsOptional() @IsBoolean() extensionAgreed?: boolean;
}
