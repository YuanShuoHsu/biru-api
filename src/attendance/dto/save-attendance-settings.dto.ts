import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsRFC3339,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class SaveAttendanceSettingsDto {
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  @IsInt() @Min(10) @Max(10000) radiusMeters: number;
  @ApiProperty({ example: ['203.0.113.7', '2001:db8::/32'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @Matches(/^[\d.:a-fA-F]{2,45}(\/\d{1,3})?$/, { each: true })
  allowedIps: string[];
  @IsInt() @Min(0) @Max(60) graceMinutes: number;
  @ApiPropertyOptional({ example: '01234567A', nullable: true, type: String })
  @IsOptional()
  @Matches(/^\d{8}[A-Z]$/)
  laborInsuranceUnitCode?: string | null;
  @ApiPropertyOptional({
    description: '勞保局核定的職災保險行業別費率編號',
    example: '42',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{1,3}$/)
  occupationalIndustryCode?: string | null;
  @ApiPropertyOptional({
    description:
      '投保人數達 50 人、收到勞保局實績費率通知時填寫（百萬分率，不含上下班費率）；未填依行業別費率',
    example: 1100,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  occupationalExperienceRateMicros?: number | null;
  @ApiProperty({
    description:
      '經工會或勞資會議同意延長工時的各期起始月（每期連續 3 個曆月）',
    example: ['2026-01', '2026-04'],
  })
  @IsArray()
  @ArrayMaxSize(40)
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { each: true })
  overtimeExtensionPeriods: string[];
  @ApiPropertyOptional({
    description:
      '僱用未滿 5 人時自願為全體員工投保勞保的起始月；曾達 5 人者依法強制，不需設定',
    example: '2026-01',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  voluntaryLaborInsuranceFrom?: string | null;
  @ApiPropertyOptional({
    description:
      '工會或勞資會議同意延長工時（含休息日出勤）的決議日；未設定時不得延長工時',
    example: '2026-01-15',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  @IsISO8601({ strict: true })
  overtimeAgreedFrom?: string | null;
  @ApiPropertyOptional({
    description: '每月發薪日，超過該月天數時為月底',
    example: 5,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  payday?: number | null;
  @ApiProperty({ description: '發薪日在薪資月份的次月' })
  @IsBoolean()
  paydayNextMonth: boolean;
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      '畫面讀到的 updatedAt，還沒設定過時為 null；設定之後被改過就回 409 attendanceSettingsModified',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string | null;
}
