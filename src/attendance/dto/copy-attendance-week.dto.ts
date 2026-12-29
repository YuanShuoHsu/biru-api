import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

import type { AttendanceDayKind } from '../../db/schema/attendance.js';

import type { AttendanceErrorCode } from '../attendance-errors.js';

export const ATTENDANCE_COPY_SKIP_REASONS = [
  'holiday',
  'restDay',
  'regularLeave',
  'employeeNotEnabled',
  'employeeNotInTeam',
  'workPermitRequired',
  'maternalNightWork',
  'shiftTooLong',
  'scheduledDailyHoursExceeded',
  'inconsistentDayKind',
  'payrollLocked',
  'reservedMakeupRest',
  'overlappingShift',
  'overlappingOtherStoreShift',
  'storeTravelTimeRequired',
  'storeTravelTimeTooShort',
  'otherStorePayrollLocked',
  'overlappingLeave',
] as const satisfies readonly (
  AttendanceErrorCode | Exclude<AttendanceDayKind, 'workday'>
)[];

export type AttendanceCopySkipReason =
  (typeof ATTENDANCE_COPY_SKIP_REASONS)[number];

export class CopyAttendanceWeekDto {
  @ApiProperty({ description: '來源週第一天（YYYY-MM-DD），往後 7 天為來源' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  from: string;
  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  weeks: number;
  @ApiPropertyOptional({ description: '只回傳預計結果，不建立班次' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

class AttendanceCopyWeekShiftResponseDto {
  @ApiProperty() sourceShiftId: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() startsAt: string;
  @ApiProperty() endsAt: string;
}

class AttendanceCopiedShiftResponseDto extends AttendanceCopyWeekShiftResponseDto {
  @ApiPropertyOptional({ description: 'dryRun 時不回傳' }) id?: string;
}

class AttendanceSkippedShiftResponseDto extends AttendanceCopyWeekShiftResponseDto {
  @ApiProperty({
    enum: ATTENDANCE_COPY_SKIP_REASONS,
    enumName: 'AttendanceCopySkipReason',
  })
  reason: AttendanceCopySkipReason;
}

export class AttendanceCopyWeekResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceCopiedShiftResponseDto })
  created: AttendanceCopiedShiftResponseDto[];
  @ApiProperty({ isArray: true, type: AttendanceSkippedShiftResponseDto })
  skipped: AttendanceSkippedShiftResponseDto[];
}
