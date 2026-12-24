import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
} from 'class-validator';

import {
  ATTENDANCE_SCHEDULED_DAY_KINDS,
  type AttendanceScheduledDayKind,
} from '../../db/schema/attendance.js';

import {
  CreateAttendanceShiftsDto,
  UpdateAttendanceShiftDto,
} from './create-attendance-shifts.dto.js';

export class CreateAttendanceShiftDraftsDto extends PickType(
  CreateAttendanceShiftsDto,
  ['shifts'] as const,
) {}

export class UpdateAttendanceShiftDraftDto extends OmitType(
  UpdateAttendanceShiftDto,
  ['dryRun'] as const,
) {}

export class PublishAttendanceShiftDraftsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsString({ each: true })
  ids: string[];
  @ApiPropertyOptional({ description: '只檢查能否發布，不寫入' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class AttendanceShiftDraftResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() employeeEmail: string;
  @ApiProperty({ nullable: true, type: String }) teamId: string | null;
  @ApiProperty({ nullable: true, type: String }) teamName: string | null;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
  @ApiProperty({
    description: '員工設有固定例假日與休息日時不需指定',
    enum: ATTENDANCE_SCHEDULED_DAY_KINDS,
    enumName: 'AttendanceScheduledDayKind',
    nullable: true,
  })
  dayKind: AttendanceScheduledDayKind | null;
  @ApiProperty() createdAt: Date;
}
