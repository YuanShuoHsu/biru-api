import { ApiProperty } from '@nestjs/swagger';

export class PrepaidReportFiguresDto {
  @ApiProperty({
    description: '本月在本店付款的付費券張數，依付款時間；不含贈送',
  })
  soldQuantity: number;

  @ApiProperty() soldAmount: number;

  @ApiProperty({
    description:
      '本店賣出的付費券本月在任何門市兌換的張數；核銷隔天才取消的，在取消當月扣回',
  })
  redeemedQuantity: number;

  @ApiProperty() redeemedAmount: number;

  @ApiProperty({ description: '本店賣出的付費券本月退券的張數，依退款時間' })
  refundedQuantity: number;

  @ApiProperty() refundedAmount: number;

  @ApiProperty({
    description: '月底（當月為現在）本店賣出、還沒兌換也沒退券的付費券張數',
  })
  outstandingQuantity: number;

  @ApiProperty({ description: '未兌換付費券的面額合計，也就是預收款' })
  outstandingAmount: number;

  @ApiProperty({ description: '本月在本店兌換的贈送券張數，沒有對應的收入' })
  giftRedeemedQuantity: number;
}

export class PrepaidReportRowDto extends PrepaidReportFiguresDto {
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;

  @ApiProperty({ description: '本店賣出、本月在其他門市兌換的面額' })
  redeemedAtOtherStoresAmount: number;

  @ApiProperty({ description: '其他門市賣出、本月在本店兌換的面額' })
  otherStoresRedeemedHereAmount: number;

  @ApiProperty({
    description:
      'redeemedAtOtherStoresAmount − otherStoresRedeemedHereAmount；正數是本店收了錢、由其他門市出餐的淨額',
  })
  crossStoreNetAmount: number;
}

export class PrepaidReportResponseDto {
  @ApiProperty() month: string;

  @ApiProperty({ description: '所有金額的幣別', example: 'TWD' })
  currency: string;

  @ApiProperty({
    description: '全品牌合計',
    type: PrepaidReportFiguresDto,
  })
  total: PrepaidReportFiguresDto;

  @ApiProperty({ type: [PrepaidReportRowDto] })
  rows: PrepaidReportRowDto[];
}
