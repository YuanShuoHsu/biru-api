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
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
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

export class GenerateAttendanceShiftDraftsDto {
  @ApiProperty({
    description: '要排的一週第一天（YYYY-MM-DD），往後 7 天為範圍',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  week: string;
  @ApiPropertyOptional({ description: '只回傳預計結果，不建立草稿' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

class AttendanceShortStaffedDraftResponseDto {
  @ApiPropertyOptional({ description: 'dryRun 時不回傳' }) id?: string;
  @ApiProperty({ nullable: true, type: String }) teamId: string | null;
  @ApiProperty({ nullable: true, type: String }) teamName: string | null;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
}

class AttendanceGeneratedDraftResponseDto extends AttendanceShortStaffedDraftResponseDto {
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
}

class AttendanceUnscheduledEmployeeResponseDto {
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
}

export class GenerateAttendanceShiftDraftsResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceGeneratedDraftResponseDto })
  created: AttendanceGeneratedDraftResponseDto[];
  @ApiProperty({
    description: '有空的人排完後仍缺人的時段',
    isArray: true,
    type: AttendanceShortStaffedDraftResponseDto,
  })
  shortStaffed: AttendanceShortStaffedDraftResponseDto[];
  @ApiProperty({
    description: '這一週沒有填可上班時段，所以不排的員工',
    isArray: true,
    type: AttendanceUnscheduledEmployeeResponseDto,
  })
  withoutAvailability: AttendanceUnscheduledEmployeeResponseDto[];
}

export class AttendanceShiftDraftResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({
    description: '還缺人的時段為 null',
    nullable: true,
    type: String,
  })
  employeeId: string | null;
  @ApiProperty({ nullable: true, type: String }) employeeName: string | null;
  @ApiProperty({ nullable: true, type: String }) employeeEmail: string | null;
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
