import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const START_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const END_TIME = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export class AttendanceWeeklyAvailabilityDto {
  @ApiProperty({ minimum: 0, maximum: 6, description: '0 為週日' })
  @IsInt()
  @Min(0)
  @Max(6)
  weekday: number;
  @ApiProperty({ description: '門市時區的 HH:mm', example: '09:00' })
  @Matches(START_TIME)
  startTime: string;
  @ApiProperty({
    description: '門市時區的 HH:mm，須晚於開始時間（不跨日，24:00 為當天結束）',
    example: '17:00',
  })
  @Matches(END_TIME)
  endTime: string;
}

export class AttendanceAvailabilityExceptionDto {
  @ApiProperty({ description: 'YYYY-MM-DD，今天起一年內' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  date: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '與 endTime 同時省略或為 null 表示整天不可上班',
    example: '09:00',
  })
  @ValidateIf(
    (dto: AttendanceAvailabilityExceptionDto) =>
      (dto.startTime ?? dto.endTime ?? null) !== null,
  )
  @Matches(START_TIME)
  startTime?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: '17:00' })
  @ValidateIf(
    (dto: AttendanceAvailabilityExceptionDto) =>
      (dto.startTime ?? dto.endTime ?? null) !== null,
  )
  @Matches(END_TIME)
  endTime?: string | null;
}

export class SaveAttendanceAvailabilityDto {
  @ApiProperty({ type: [AttendanceWeeklyAvailabilityDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AttendanceWeeklyAvailabilityDto)
  weekly: AttendanceWeeklyAvailabilityDto[];
  @ApiProperty({
    type: [AttendanceAvailabilityExceptionDto],
    description: '取代今天起的單日例外，今天以前的保留',
  })
  @IsArray()
  @ArrayMaxSize(400)
  @ValidateNested({ each: true })
  @Type(() => AttendanceAvailabilityExceptionDto)
  exceptions: AttendanceAvailabilityExceptionDto[];
}

export class RemindAttendanceAvailabilityDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  employeeIds: string[];
}

export class AttendanceAvailabilityQueryDto {
  @IsOptional() @IsUUID() employeeId?: string;
}

class AttendanceAvailabilityExceptionResponseDto {
  @ApiProperty() date: string;
  @ApiProperty({ type: String, nullable: true }) startTime: string | null;
  @ApiProperty({ type: String, nullable: true }) endTime: string | null;
}

export class AttendanceAvailabilityResponseDto {
  @ApiProperty({ type: [AttendanceWeeklyAvailabilityDto] })
  weekly: AttendanceWeeklyAvailabilityDto[];
  @ApiProperty({
    type: [AttendanceAvailabilityExceptionResponseDto],
    description: '今天起的單日例外',
  })
  exceptions: AttendanceAvailabilityExceptionResponseDto[];
}

export class AttendanceEmployeeAvailabilityResponseDto extends AttendanceAvailabilityResponseDto {
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() employeeEmail: string;
}
