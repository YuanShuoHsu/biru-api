import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const ATTENDANCE_LEAVE_BALANCE_STRING_FILTER_FIELDS = [
  'employeeName',
  'employeeEmail',
] as const;

export const ATTENDANCE_LEAVE_BALANCE_ENUM_FILTER_FIELDS = [
  'leaveTypeName',
  'leaveTypeStatutoryKind',
] as const;

export const ATTENDANCE_LEAVE_BALANCE_DATE_FILTER_FIELDS = [
  'startsAt',
  'endsAt',
] as const;

export const ATTENDANCE_LEAVE_BALANCE_NUMBER_FILTER_FIELDS = [
  'year',
  'grantedMinutes',
  'usedMinutes',
  'remainingMinutes',
] as const;

const ATTENDANCE_LEAVE_BALANCE_FILTER_FIELDS = [
  ...ATTENDANCE_LEAVE_BALANCE_STRING_FILTER_FIELDS,
  ...ATTENDANCE_LEAVE_BALANCE_ENUM_FILTER_FIELDS,
  ...ATTENDANCE_LEAVE_BALANCE_DATE_FILTER_FIELDS,
  ...ATTENDANCE_LEAVE_BALANCE_NUMBER_FILTER_FIELDS,
] as const;

type AttendanceLeaveBalanceFilterField =
  (typeof ATTENDANCE_LEAVE_BALANCE_FILTER_FIELDS)[number];

const ATTENDANCE_LEAVE_BALANCE_SORT_FIELDS =
  ATTENDANCE_LEAVE_BALANCE_FILTER_FIELDS;

type AttendanceLeaveBalanceSortField =
  (typeof ATTENDANCE_LEAVE_BALANCE_SORT_FIELDS)[number];

export class AttendanceLeaveBalancePaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ATTENDANCE_LEAVE_BALANCE_FILTER_FIELDS,
    enumName: 'AttendanceLeaveBalanceFilterField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_LEAVE_BALANCE_FILTER_FIELDS)
  filterField?: AttendanceLeaveBalanceFilterField;
  @ApiPropertyOptional({
    enum: ATTENDANCE_LEAVE_BALANCE_SORT_FIELDS,
    enumName: 'AttendanceLeaveBalanceSortField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_LEAVE_BALANCE_SORT_FIELDS)
  sortBy?: AttendanceLeaveBalanceSortField;
}

export class AttendanceLeaveBalanceExportQueryDto extends OmitType(
  AttendanceLeaveBalancePaginationQueryDto,
  ['limit', 'offset'] as const,
) {}
