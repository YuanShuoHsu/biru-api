import { ApiProperty, OmitType } from '@nestjs/swagger';

import { CreateOrderRefundDto } from '../../ecpay/dto/order-refund.dto.js';

export class CreatePrepaidRefundDto extends OmitType(CreateOrderRefundDto, [
  'items',
] as const) {}

export class PrepaidRefundPreviewDto {
  @ApiProperty({ description: '會退給客人的總金額，不收手續費' })
  amount: number;

  @ApiProperty({
    description:
      '其中要由店家自行退給客人的金額：價金保管期已過，或是隔天取消訂單補發的券，款項已經撥給店家',
  })
  manualAmount: number;

  @ApiProperty({
    description:
      '會退掉的券數；綠界發行不出券、改為退刷整筆款項時為 0，只看 amount',
  })
  quantity: number;

  @ApiProperty({
    description: '被還沒取餐的訂單保留、這次退不掉的券數',
  })
  reservedQuantity: number;

  @ApiProperty({ description: '會跟著失效的贈送券數' })
  voidedGiftQuantity: number;
}
