import {
  ATTENDANCE_DAY_KINDS,
  type AttendanceDayKind,
  attendanceRequestKind,
  attendanceRequestStatus,
  OPEN_SHIFT_STATUSES,
  OVERTIME_REVOCATION_STATUSES,
  type OpenShiftStatus,
  type OvertimeRevocationStatus,
  STATUTORY_LEAVE_KINDS,
  type StatutoryLeaveKind,
} from '../../db/schema/attendance.js';

import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { AttendanceEventResponseDto } from './attendance-shift-response.dto.js';

class EmergencyWorkResponseDto {
  @ApiProperty({
    enum: ['disaster', 'incident', 'unexpected'],
    enumName: 'AttendanceEmergencyCause',
  })
  cause: 'disaster' | 'incident' | 'unexpected';
  @ApiProperty() reportedAt: string;
  @ApiProperty() makeupStartsAt: string;
  @ApiProperty() makeupEndsAt: string;
}

export class AttendanceRequestResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() employeeEmail: string;
  @ApiPropertyOptional() shiftId: string | null;
  @ApiProperty({
    enum: attendanceRequestKind.enumValues,
    enumName: 'AttendanceRequestKind',
  })
  kind: (typeof attendanceRequestKind.enumValues)[number];
  @ApiProperty({
    enum: attendanceRequestStatus.enumValues,
    enumName: 'AttendanceRequestStatus',
  })
  status: (typeof attendanceRequestStatus.enumValues)[number];
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
  @ApiProperty() reason: string;
  @ApiPropertyOptional() reviewReason: string | null;
  @ApiPropertyOptional({
    enum: OVERTIME_REVOCATION_STATUSES,
    enumName: 'OvertimeRevocationStatus',
    nullable: true,
    description: '主管提出撤銷已核准的加班；員工同意前維持原本的加班',
  })
  revocationStatus: OvertimeRevocationStatus | null;
  @ApiPropertyOptional() revocationReason: string | null;
  @ApiPropertyOptional() revocationRequestedBy: string | null;
  @ApiPropertyOptional() counterpartEmployeeId: string | null;
  @ApiPropertyOptional({ description: '換班的對象' })
  counterpartEmployeeName: string | null;
  @ApiProperty({ description: '在「我的申請單」裡，自己是被邀請換班的一方' })
  isCounterpart: boolean;
  @ApiProperty({
    description: '自己能不能審核：不是當事人，或店裡沒有其他人能審',
  })
  reviewable: boolean;
  @ApiPropertyOptional() counterpartShiftId: string | null;
  @ApiPropertyOptional({ description: '對方要換過來的班' })
  counterpartStartsAt: Date | null;
  @ApiPropertyOptional() counterpartEndsAt: Date | null;
  @ApiPropertyOptional() counterpartAgreedAt: Date | null;
  @ApiPropertyOptional() openShiftId: string | null;
  @ApiPropertyOptional({
    description:
      '讓出或認領的空班：open 等人接手、filled 已有人接手、closed 不再開放',
    enum: OPEN_SHIFT_STATUSES,
    enumName: 'OpenShiftStatus',
    nullable: true,
  })
  openShiftStatus: OpenShiftStatus | null;
  @ApiPropertyOptional() leaveTypeId: string | null;
  @ApiPropertyOptional() leaveTypeName: string | null;
  @ApiPropertyOptional({
    enum: STATUTORY_LEAVE_KINDS,
    enumName: 'StatutoryLeaveKind',
    nullable: true,
  })
  leaveTypeStatutoryKind: StatutoryLeaveKind | null;
  @ApiProperty() calendarLeave: boolean;
  @ApiPropertyOptional() leaveCaseId: string | null;
  @ApiPropertyOptional() leaveMinutes: number | null;
  @ApiPropertyOptional() paidPercent: number | null;
  @ApiPropertyOptional() reviewedBy: string | null;
  @ApiPropertyOptional({ type: EmergencyWorkResponseDto })
  emergency: EmergencyWorkResponseDto | null;
  @ApiProperty({
    enum: ['daily', 'continuous'],
    enumName: 'AttendanceParentalMode',
    nullable: true,
  })
  parentalMode: 'daily' | 'continuous' | null;
  @ApiProperty() returnPending: boolean;
  @ApiPropertyOptional() originalEndsAt: Date | null;
  @ApiPropertyOptional({
    description:
      '留停、產假或流產假可以提前恢復上班的最早日期，不能提前時為 null',
  })
  earliestReturnsAt: Date | null;
  @ApiPropertyOptional({ isArray: true, type: AttendanceEventResponseDto })
  correctedEvents: AttendanceEventResponseDto[] | null;
  @ApiPropertyOptional() shiftStartsAt: Date | null;
  @ApiPropertyOptional() shiftEndsAt: Date | null;
  @ApiPropertyOptional({
    enum: ATTENDANCE_DAY_KINDS,
    enumName: 'AttendanceDayKind',
    nullable: true,
  })
  shiftDayKind: AttendanceDayKind | null;
  @ApiPropertyOptional({ isArray: true, type: AttendanceEventResponseDto })
  originalEvents: AttendanceEventResponseDto[] | null;
  @ApiPropertyOptional() reviewedAt: Date | null;
  @ApiProperty() createdAt: Date;
}

export class AttendanceRequestRecordResponseDto extends OmitType(
  AttendanceRequestResponseDto,
  [
    'employeeName',
    'employeeEmail',
    'leaveTypeName',
    'leaveTypeStatutoryKind',
    'calendarLeave',
    'parentalMode',
    'earliestReturnsAt',
    'returnPending',
    'shiftStartsAt',
    'shiftEndsAt',
    'shiftDayKind',
    'originalEvents',
    'counterpartEmployeeName',
    'openShiftStatus',
    'isCounterpart',
    'reviewable',
  ] as const,
) {}

export class AttendanceRequestsResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceRequestResponseDto })
  data: AttendanceRequestResponseDto[];
  @ApiProperty() total: number;
}

export class AttendanceReviewCountsResponseDto {
  @ApiProperty() requests: number;
  @ApiProperty() parentalReturns: number;
  @ApiProperty() extraWork: number;
  @ApiProperty({ description: '本年度待指定或須撤銷的國定假日補假' })
  holidaySubstitutes: number;
  @ApiProperty({ description: '工作許可即將到期或已失效的員工' })
  workPermits: number;
  @ApiProperty({ description: '健康檢查即將到期或無效的員工' })
  healthChecks: number;
  @ApiProperty({ description: '衛生教育訓練時數即將不足或不足的員工' })
  hygieneTrainings: number;
}
