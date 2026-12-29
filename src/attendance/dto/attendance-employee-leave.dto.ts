import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

import { AttendanceLeaveBalanceResponseDto } from './attendance-leave-balance-response.dto.js';
import { AttendanceLeaveCaseResponseDto } from './attendance-leave-case-response.dto.js';

export const ATTENDANCE_EMPLOYEE_LEAVE_STRING_FILTER_FIELDS = [
  'employeeName',
  'employeeEmail',
] as const;

export const ATTENDANCE_EMPLOYEE_LEAVE_DATE_FILTER_FIELDS = [
  'annualEndsAt',
] as const;

export const ATTENDANCE_EMPLOYEE_LEAVE_NUMBER_FILTER_FIELDS = [
  'annualRemainingMinutes',
  'personalRemainingMinutes',
  'sickRemainingMinutes',
] as const;

const ATTENDANCE_EMPLOYEE_LEAVE_FILTER_FIELDS = [
  ...ATTENDANCE_EMPLOYEE_LEAVE_STRING_FILTER_FIELDS,
  ...ATTENDANCE_EMPLOYEE_LEAVE_DATE_FILTER_FIELDS,
  ...ATTENDANCE_EMPLOYEE_LEAVE_NUMBER_FILTER_FIELDS,
] as const;

type AttendanceEmployeeLeaveFilterField =
  (typeof ATTENDANCE_EMPLOYEE_LEAVE_FILTER_FIELDS)[number];

const ATTENDANCE_EMPLOYEE_LEAVE_SORT_FIELDS =
  ATTENDANCE_EMPLOYEE_LEAVE_FILTER_FIELDS;

type AttendanceEmployeeLeaveSortField =
  (typeof ATTENDANCE_EMPLOYEE_LEAVE_SORT_FIELDS)[number];

export class AttendanceEmployeeLeavePaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ATTENDANCE_EMPLOYEE_LEAVE_FILTER_FIELDS,
    enumName: 'AttendanceEmployeeLeaveFilterField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_EMPLOYEE_LEAVE_FILTER_FIELDS)
  filterField?: AttendanceEmployeeLeaveFilterField;
  @ApiPropertyOptional({
    enum: ATTENDANCE_EMPLOYEE_LEAVE_SORT_FIELDS,
    enumName: 'AttendanceEmployeeLeaveSortField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_EMPLOYEE_LEAVE_SORT_FIELDS)
  sortBy?: AttendanceEmployeeLeaveSortField;
}

class AttendanceEmployeeLeaveBalanceDto extends PickType(
  AttendanceLeaveBalanceResponseDto,
  [
    'id',
    'leaveTypeName',
    'leaveTypeStatutoryKind',
    'remainingMinutes',
  ] as const,
) {}

class AttendanceEmployeeLeaveCaseDto extends PickType(
  AttendanceLeaveCaseResponseDto,
  [
    'id',
    'leaveTypeName',
    'leaveTypeStatutoryKind',
    'calendarLeave',
    'endsAt',
  ] as const,
) {
  @ApiProperty() remainingMinutes: number;
}

class AttendanceEmployeeLeaveResponseDto {
  @ApiProperty({ description: '員工 id' }) id: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() employeeEmail: string;
  @ApiProperty({ type: Number, nullable: true })
  annualRemainingMinutes: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  annualEndsAt: Date | null;
  @ApiProperty({ type: Number, nullable: true })
  personalRemainingMinutes: number | null;
  @ApiProperty({ type: Number, nullable: true })
  sickRemainingMinutes: number | null;
  @ApiProperty({
    description: '今年的自訂假別餘額',
    isArray: true,
    type: AttendanceEmployeeLeaveBalanceDto,
  })
  customBalances: AttendanceEmployeeLeaveBalanceDto[];
  @ApiProperty({
    description: '還沒過期的事件假額度',
    isArray: true,
    type: AttendanceEmployeeLeaveCaseDto,
  })
  leaveCases: AttendanceEmployeeLeaveCaseDto[];
}

export class AttendanceEmployeeLeavesResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceEmployeeLeaveResponseDto })
  data: AttendanceEmployeeLeaveResponseDto[];
  @ApiProperty() total: number;
}
