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
  @ApiProperty({
    description: '同意以電子方式簽署就食名單的時間；沒有同意時為 null',
    nullable: true,
    type: Date,
  })
  mealSignatureAgreedAt: Date | null;
}
