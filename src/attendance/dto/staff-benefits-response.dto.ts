import { ApiProperty } from '@nestjs/swagger';

import {
  ATTENDANCE_EMPLOYMENT_TYPES,
  type AttendanceEmploymentType,
} from '../../db/schema/attendance.js';

class StaffBenefitQuotaResponseDto {
  @ApiProperty() count: number;
  @ApiProperty() available: number;
}

export class StaffBenefitsResponseDto {
  @ApiProperty({
    enum: ATTENDANCE_EMPLOYMENT_TYPES,
    enumName: 'AttendanceEmploymentType',
  })
  employmentType: AttendanceEmploymentType;
  @ApiProperty({ type: StaffBenefitQuotaResponseDto })
  drinks: StaffBenefitQuotaResponseDto;
  @ApiProperty({ type: StaffBenefitQuotaResponseDto })
  meals: StaffBenefitQuotaResponseDto;
  @ApiProperty({ nullable: true, type: Number, example: 0.85 })
  discountRate: number | null;
}
