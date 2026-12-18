import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const ATTENDANCE_SHIFT_STRING_FILTER_FIELDS = [
  'employeeName',
  'employeeEmail',
  'teamName',
] as const;

export const ATTENDANCE_SHIFT_DATE_FILTER_FIELDS = [
  'startsAt',
  'endsAt',
  'clockInAt',
  'clockOutAt',
] as const;

export const ATTENDANCE_SHIFT_ENUM_FILTER_FIELDS = ['dayKind'] as const;

const ATTENDANCE_SHIFT_FILTER_FIELDS = [
  ...ATTENDANCE_SHIFT_STRING_FILTER_FIELDS,
  ...ATTENDANCE_SHIFT_DATE_FILTER_FIELDS,
  ...ATTENDANCE_SHIFT_ENUM_FILTER_FIELDS,
] as const;

type AttendanceShiftFilterField =
  (typeof ATTENDANCE_SHIFT_FILTER_FIELDS)[number];

const ATTENDANCE_SHIFT_SORT_FIELDS = [
  ...ATTENDANCE_SHIFT_FILTER_FIELDS,
  'state',
] as const;

type AttendanceShiftSortField = (typeof ATTENDANCE_SHIFT_SORT_FIELDS)[number];

export class AttendanceShiftPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ATTENDANCE_SHIFT_FILTER_FIELDS,
    enumName: 'AttendanceShiftFilterField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_SHIFT_FILTER_FIELDS)
  filterField?: AttendanceShiftFilterField;
  @ApiPropertyOptional({
    enum: ATTENDANCE_SHIFT_SORT_FIELDS,
    enumName: 'AttendanceShiftSortField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_SHIFT_SORT_FIELDS)
  sortBy?: AttendanceShiftSortField;
  @ApiPropertyOptional({
    description: '只列出有排班外打卡時數尚未審核的班次',
    enum: ['true'],
  })
  @IsOptional()
  @IsIn(['true'])
  unreviewedOvertime?: 'true';
  @ApiPropertyOptional({
    description: '只列出缺勤或未打下班卡、會擋住薪資結算的班次',
    enum: ['true'],
  })
  @IsOptional()
  @IsIn(['true'])
  incompleteAttendance?: 'true';
}

export class AttendanceShiftExportQueryDto extends OmitType(
  AttendanceShiftPaginationQueryDto,
  ['limit', 'offset', 'unreviewedOvertime', 'incompleteAttendance'] as const,
) {}
