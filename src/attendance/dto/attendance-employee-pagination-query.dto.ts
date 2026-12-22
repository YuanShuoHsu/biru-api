import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export const ATTENDANCE_EMPLOYEE_STRING_FILTER_FIELDS = [
  'name',
  'email',
  'jobTitle',
] as const;

export const ATTENDANCE_EMPLOYEE_DATE_FILTER_FIELDS = [
  'hiredAt',
  'terminatedAt',
] as const;

export const ATTENDANCE_EMPLOYEE_ENUM_FILTER_FIELDS = [
  'employmentType',
  'legalStatus',
  'status',
  'workPermitStatus',
  'healthCheckStatus',
  'hygieneTrainingStatus',
] as const;

const ATTENDANCE_EMPLOYEE_FILTER_FIELDS = [
  ...ATTENDANCE_EMPLOYEE_STRING_FILTER_FIELDS,
  ...ATTENDANCE_EMPLOYEE_DATE_FILTER_FIELDS,
  ...ATTENDANCE_EMPLOYEE_ENUM_FILTER_FIELDS,
] as const;

type AttendanceEmployeeFilterField =
  (typeof ATTENDANCE_EMPLOYEE_FILTER_FIELDS)[number];

const ATTENDANCE_EMPLOYEE_SORT_FIELDS = ATTENDANCE_EMPLOYEE_FILTER_FIELDS;

type AttendanceEmployeeSortField =
  (typeof ATTENDANCE_EMPLOYEE_SORT_FIELDS)[number];

export class AttendanceEmployeePaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ATTENDANCE_EMPLOYEE_FILTER_FIELDS,
    enumName: 'AttendanceEmployeeFilterField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_EMPLOYEE_FILTER_FIELDS)
  filterField?: AttendanceEmployeeFilterField;
  @ApiPropertyOptional({
    enum: ATTENDANCE_EMPLOYEE_SORT_FIELDS,
    enumName: 'AttendanceEmployeeSortField',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_EMPLOYEE_SORT_FIELDS)
  sortBy?: AttendanceEmployeeSortField;
}

export class AttendanceEmployeeExportQueryDto extends OmitType(
  AttendanceEmployeePaginationQueryDto,
  ['limit', 'offset'] as const,
) {}
