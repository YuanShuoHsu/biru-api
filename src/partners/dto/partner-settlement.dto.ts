import { ApiProperty } from '@nestjs/swagger';

import { IsISO8601, Matches } from 'class-validator';

import {
  type PartnerPayeeType,
  partnerPayeeTypeEnum,
} from '../../db/schema/partners.js';

export class PartnerSettlementQueryDto {
  @ApiProperty({ description: 'YYYY，結算月份的年度', example: '2026' })
  @Matches(/^20\d{2}$/)
  year: string;
}

export class PayPartnerSettlementDto {
  @ApiProperty({ description: '付款日（YYYY-MM-DD），不能晚於今天' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  paidOn: string;
}

export class PartnerSettlementDto {
  @ApiProperty() id: string;
  @ApiProperty() partnerId: string;
  @ApiProperty() partnerName: string;
  @ApiProperty({ description: 'YYYY-MM' }) month: string;
  @ApiProperty({ description: '所有金額的幣別', example: 'TWD' })
  currency: string;
  @ApiProperty({ description: '這一期新增的分潤' })
  commission: number;
  @ApiProperty({ description: '已結算的訂單後來退款而扣回，0 或負數' })
  clawback: number;
  @ApiProperty({ description: '前一期不夠扣而留下來的金額，0 或負數' })
  carriedOver: number;
  @ApiProperty({ description: '應付金額；不夠扣時為 0，差額留到下一期' })
  payable: number;
  @ApiProperty({
    enum: partnerPayeeTypeEnum.enumValues,
    enumName: 'PartnerPayeeType',
  })
  payeeType: PartnerPayeeType;
  @ApiProperty({
    description:
      '扣繳稅額；付款前依目前的受款人身分與費率試算，null = 沒有可用的費率',
    nullable: true,
    type: Number,
  })
  withholdingTax: number | null;
  @ApiProperty({
    description: '二代健保補充保險費；同扣繳稅額，付款前為試算',
    nullable: true,
    type: Number,
  })
  healthSupplement: number | null;
  @ApiProperty({ description: '實付金額', nullable: true, type: Number })
  netPay: number | null;
  @ApiProperty({
    description: '付款日（YYYY-MM-DD）；null = 還沒付',
    nullable: true,
    type: String,
  })
  paidOn: string | null;
}
