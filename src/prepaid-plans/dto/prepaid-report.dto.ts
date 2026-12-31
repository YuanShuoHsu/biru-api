import { ApiProperty } from '@nestjs/swagger';

class PrepaidRedeemedFiguresDto {
  @ApiProperty({
    description:
      '本月兌換的付費券張數；核銷隔天才取消的，在取消當月扣回。不含贈送',
  })
  redeemedQuantity: number;

  @ApiProperty({ description: '兌換的付費券售價合計，計入兌換門市的營收' })
  redeemedAmount: number;

  @ApiProperty({ description: '本月兌換的贈送券張數，沒有對應的收入' })
  giftRedeemedQuantity: number;
}

export class PrepaidReportTotalDto extends PrepaidRedeemedFiguresDto {
  @ApiProperty({ description: '本月付款的付費券張數，依付款時間；不含贈送' })
  soldQuantity: number;

  @ApiProperty() soldAmount: number;

  @ApiProperty({ description: '本月退券的張數，依退款時間' })
  refundedQuantity: number;

  @ApiProperty() refundedAmount: number;

  @ApiProperty({
    description: '月底（當月為現在）還沒兌換也沒退券的付費券張數',
  })
  outstandingQuantity: number;

  @ApiProperty({ description: '未兌換付費券的售價合計，也就是預收款' })
  outstandingAmount: number;
}

export class PrepaidReportRowDto extends PrepaidRedeemedFiguresDto {
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;
}

export class PrepaidReportResponseDto {
  @ApiProperty() month: string;

  @ApiProperty({ description: '所有金額的幣別', example: 'TWD' })
  currency: string;

  @ApiProperty({
    description: '全品牌合計；券由品牌販售，銷售與退券不分門市',
    type: PrepaidReportTotalDto,
  })
  total: PrepaidReportTotalDto;

  @ApiProperty({ description: '各門市的兌換', type: [PrepaidReportRowDto] })
  rows: PrepaidReportRowDto[];
}
