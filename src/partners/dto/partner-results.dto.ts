import { ApiProperty, PickType } from '@nestjs/swagger';

import { PartnerSettlementDto } from './partner-settlement.dto.js';

class PartnerResultsCodeDto {
  @ApiProperty() code: string;
  @ApiProperty() isDisabled: boolean;
}

export class PartnerResultsMonthDto {
  @ApiProperty({ description: 'YYYY-MM' }) month: string;
  @ApiProperty({ description: '合作連結被打開的次數' }) clicks: number;
  @ApiProperty({ description: '用了合作碼且已取餐的訂單數' }) orders: number;
  @ApiProperty() newCustomers: number;
  @ApiProperty({ description: '分潤' }) commission: number;
}

export class PartnerResultsSettlementDto extends PickType(
  PartnerSettlementDto,
  [
    'month',
    'commission',
    'clawback',
    'carriedOver',
    'payable',
    'withholdingTax',
    'healthSupplement',
    'netPay',
    'paidOn',
  ],
) {}

export class PartnerResultsPageDto {
  @ApiProperty() partnerName: string;
  @ApiProperty({ description: '所有金額的幣別', example: 'TWD' })
  currency: string;
  @ApiProperty({ type: [PartnerResultsCodeDto] })
  codes: PartnerResultsCodeDto[];
  @ApiProperty({ description: '還沒結算的分潤，之後退款會減少' })
  unsettledCommission: number;
  @ApiProperty({
    description: '最近 12 個月，新的在前',
    type: [PartnerResultsMonthDto],
  })
  months: PartnerResultsMonthDto[];
  @ApiProperty({
    description: '每月結算，新的在前',
    type: [PartnerResultsSettlementDto],
  })
  settlements: PartnerResultsSettlementDto[];
}
