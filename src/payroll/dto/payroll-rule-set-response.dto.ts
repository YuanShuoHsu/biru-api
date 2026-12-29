import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { OUTDATABLE_GRADES } from '../rule-source.js';

class WithholdingBracketResponseDto {
  @ApiPropertyOptional({ nullable: true, type: Number }) upTo: number | null;
  @ApiProperty() rateBp: number;
}

class WithholdingTableResponseDto {
  @ApiProperty() year: number;
  @ApiProperty() exemption: number;
  @ApiProperty() standardDeduction: number;
  @ApiProperty() salaryDeduction: number;
  @ApiProperty({ isArray: true, type: WithholdingBracketResponseDto })
  brackets: WithholdingBracketResponseDto[];
  @ApiProperty() retirementExemptPerYear: number;
  @ApiProperty() retirementHalfTaxablePerYear: number;
}

export class OccupationalIndustryRateResponseDto {
  @ApiProperty({ description: '費率編號' }) code: string;
  @ApiProperty() category: string;
  @ApiProperty() industry: string;
  @ApiProperty({ description: '行業別災害費率（百萬分率，不含上下班費率）' })
  rateMicros: number;
}

class ConfirmedYearsResponseDto {
  @ApiPropertyOptional() employmentInsuredWageCap?: number;
  @ApiPropertyOptional() healthRates?: number;
}

class TaiwanRuleSetResponseDto {
  @ApiProperty() laborPercentBp: number;
  @ApiProperty() employmentPercentBp: number;
  @ApiProperty() healthPercentBp: number;
  @ApiProperty() laborEmployeeShareBp: number;
  @ApiProperty() laborEmployerShareBp: number;
  @ApiProperty() healthEmployeeShareBp: number;
  @ApiProperty() healthEmployerShareBp: number;
  @ApiProperty() healthAverageDependentsBp: number;
  @ApiProperty() commutingAccidentRateMicros: number;
  @ApiProperty() wageGuaranteeRateMicros: number;
  @ApiProperty() withholdingRateBp: number;
  @ApiProperty() withholdingExemptTaxCents: string;
  @ApiProperty({ type: WithholdingTableResponseDto })
  withholdingTable: WithholdingTableResponseDto;
  @ApiProperty() healthSupplementRateBp: number;
  @ApiProperty({ type: [Number] }) laborGrades: number[];
  @ApiProperty({ type: [Number] }) partTimeLaborGrades: number[];
  @ApiPropertyOptional({
    description: '就保月投保薪資上限；沒有值的期別與勞保相同',
  })
  employmentInsuredWageCap?: number;
  @ApiPropertyOptional({
    description: '沒有可匯入資料集的項目，已依官方公告確認到哪一年',
    type: ConfirmedYearsResponseDto,
  })
  confirmedYears?: ConfirmedYearsResponseDto;
  @ApiProperty({ type: [Number] }) occupationalGrades: number[];
  @ApiProperty({ type: [Number] }) pensionGrades: number[];
  @ApiProperty({ type: [Number] }) healthGrades: number[];
  @ApiProperty() minimumMonthlyWageCents: string;
  @ApiProperty() minimumHourlyWageCents: string;
  @ApiPropertyOptional({
    isArray: true,
    type: OccupationalIndustryRateResponseDto,
  })
  occupationalIndustryRates?: OccupationalIndustryRateResponseDto[];
}

class PayrollRuleSourceResponseDto {
  @ApiProperty() label: string;
  @ApiProperty() url: string;
  @ApiPropertyOptional({
    description:
      '平台管理員依這份公告確認的欄位，可再更正；可能沿用自前一期，本期仍在 unconfirmed 時以 unconfirmed 為準',
    enum: ['minimumHourlyWageCents'],
  })
  confirms?: 'minimumHourlyWageCents';
}

export class PayrollRuleSetResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() jurisdiction: string;
  @ApiProperty() effectiveFrom: string;
  @ApiProperty() ruleVersion: string;
  @ApiProperty({ type: TaiwanRuleSetResponseDto })
  rules: TaiwanRuleSetResponseDto;
  @ApiProperty() origin: string;
  @ApiProperty({ isArray: true, type: PayrollRuleSourceResponseDto })
  sources: PayrollRuleSourceResponseDto[];
  @ApiPropertyOptional() ratesCarriedFrom: string | null;
  @ApiPropertyOptional() fetchedAt: Date | null;
  @ApiPropertyOptional() checkedAt: Date | null;
  @ApiProperty({
    description: '最新一期且本月（平台時區）尚未成功確認官方來源',
  })
  stale: boolean;
  @ApiProperty({ enum: ['minimumHourlyWageCents'], isArray: true })
  unconfirmed: (keyof TaiwanRuleSetResponseDto)[];
  @ApiProperty({
    description: '第一級低於該期每月最低工資、仍沿用舊表的投保級距',
    enum: OUTDATABLE_GRADES,
    isArray: true,
  })
  outdatedGrades: (typeof OUTDATABLE_GRADES)[number][];
  @ApiProperty() createdAt: Date;
}

export class PayrollRuleIngestResponseDto {
  @ApiProperty({ type: [String] }) written: string[];
  @ApiProperty({ type: [String] }) skipped: string[];
  @ApiProperty({ type: [String] }) rejected: string[];
  @ApiProperty() checked: boolean;
  @ApiProperty({ type: [Number] }) holidayYears: number[];
  @ApiProperty({
    description: '必要年度（今年，11 月起含明年）中這次沒寫入國定假日的年度',
    type: [Number],
  })
  missingHolidayYears: number[];
}
