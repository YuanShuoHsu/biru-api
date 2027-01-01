import { ApiProperty } from '@nestjs/swagger';

import { Matches } from 'class-validator';

export class PointReportQueryDto {
  @ApiProperty({ description: '對帳月份（Asia/Taipei）', example: '2026-10' })
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/)
  month: string;
}

class PointReportAmountsDto {
  @ApiProperty() earnedAmount: number;
  @ApiProperty() grantedAmount: number;
  @ApiProperty() redeemedAmount: number;
  @ApiProperty() expiredAmount: number;
  @ApiProperty() outstandingAmount: number;
  @ApiProperty() crossStoreNetAmount: number;
}

export class PointReportRowDto {
  @ApiProperty({
    description: '發放門市；null 為品牌發放、不屬於門市的貓罐頭',
    nullable: true,
    type: String,
  })
  organizationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  organizationName: string | null;

  @ApiProperty({
    description: '本月付款訂單取得的貓罐頭，依訂單付款時間',
  })
  earnedPoints: number;

  @ApiProperty({ description: '本月人工加點' })
  grantedPoints: number;

  @ApiProperty({ description: '本店的貓罐頭本月被兌換成兌換券的數量' })
  redeemedPoints: number;

  @ApiProperty({
    description: '本店的貓罐頭兌換出的券，本月用在本店未取消訂單的數量',
  })
  usedAtOwnStorePoints: number;

  @ApiProperty({
    description: '本店的貓罐頭兌換出的券，本月用在其他門市未取消訂單的數量',
  })
  usedAtOtherStoresPoints: number;

  @ApiProperty({
    description: '其他門市（含品牌發放）的貓罐頭兌換出的券，本月用在本店的數量',
  })
  otherStoresUsedHerePoints: number;

  @ApiProperty({
    description: 'usedAtOtherStoresPoints − otherStoresUsedHerePoints',
  })
  crossStoreNetPoints: number;

  @ApiProperty({
    description: '本店的貓罐頭兌換出、到月底仍未使用也沒過期的數量',
  })
  unusedRedeemedPoints: number;

  @ApiProperty({ description: '本月退款收回的貓罐頭' })
  revokedPoints: number;

  @ApiProperty({ description: '本月訂單取消收回的貓罐頭' })
  cancelledPoints: number;

  @ApiProperty({ description: '本月人工扣除的貓罐頭' })
  adjustedPoints: number;

  @ApiProperty({ description: '本月用來抵銷欠額的貓罐頭' })
  settledPoints: number;

  @ApiProperty({ description: '本月到期失效、未使用的貓罐頭' })
  expiredPoints: number;

  @ApiProperty({ description: '月底（當月為現在）仍可使用的貓罐頭' })
  outstandingPoints: number;

  @ApiProperty({
    description: '扣除明細上線前已用掉、無法分配到用途的貓罐頭（上線前未分配）',
  })
  unallocatedLegacyPoints: number;

  @ApiProperty({ description: '貓罐頭兌換券本月在本店未取消訂單折抵的金額' })
  discountAmount: number;

  @ApiProperty({
    description: '以每點會計價值換算的金額；未設定會計價值時為 null',
    nullable: true,
    type: PointReportAmountsDto,
  })
  amounts: PointReportAmountsDto | null;
}

export class PointReportResponseDto {
  @ApiProperty() month: string;

  @ApiProperty({ nullable: true, type: String })
  accountingValuePerPoint: string | null;

  @ApiProperty({ type: [PointReportRowDto] })
  rows: PointReportRowDto[];
}

export class PointReportCounterpartDto {
  @ApiProperty({
    description: '對方門市；null 為品牌發放、不屬於門市的貓罐頭',
    nullable: true,
    type: String,
  })
  organizationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  organizationName: string | null;

  @ApiProperty({ description: '本店的貓罐頭本月用在對方門市的數量' })
  usedThereFromHerePoints: number;

  @ApiProperty({ description: '對方的貓罐頭本月用在本店的數量' })
  usedHereFromTherePoints: number;

  @ApiProperty({
    description: 'usedThereFromHerePoints − usedHereFromTherePoints',
  })
  netPoints: number;

  @ApiProperty({
    description: '以每點會計價值換算的 netPoints；未設定會計價值時為 null',
    nullable: true,
    type: Number,
  })
  netAmount: number | null;
}

export class PointReportDetailResponseDto {
  @ApiProperty() month: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;

  @ApiProperty({ nullable: true, type: String })
  accountingValuePerPoint: string | null;

  @ApiProperty({ type: [PointReportCounterpartDto] })
  rows: PointReportCounterpartDto[];
}
