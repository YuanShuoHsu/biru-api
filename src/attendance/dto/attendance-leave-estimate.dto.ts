import { ApiProperty } from '@nestjs/swagger';

import { IsISO8601, IsOptional, IsRFC3339, IsUUID } from 'class-validator';

export class AttendanceLeaveEstimateQueryDto {
  @IsUUID() leaveTypeId: string;
  @IsOptional() @IsUUID() leaveCaseId?: string;
  @IsRFC3339() @IsISO8601({ strict: true }) startsAt: string;
  @IsRFC3339() @IsISO8601({ strict: true }) endsAt: string;
}

export class AttendanceLeaveEstimateResponseDto {
  @ApiProperty() minutes: number;
  @ApiProperty() calendarLeave: boolean;
}
