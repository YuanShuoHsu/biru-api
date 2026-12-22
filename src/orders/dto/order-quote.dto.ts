import { ApiProperty, PickType } from '@nestjs/swagger';

import { orderErrorCodes, type OrderErrorCode } from '../order-errors.js';

import { ExpectedPointsDto } from './expected-points.dto.js';

export class OrderQuoteDto extends PickType(ExpectedPointsDto, [
  'items',
  'mode',
] as const) {}

export class OrderItemUnavailableDto {
  @ApiProperty({
    description: '與送單時會回的錯誤代碼相同',
    enum: orderErrorCodes,
    enumName: 'OrderErrorCode',
  })
  code: OrderErrorCode;

  @ApiProperty({ description: '依請求語系翻譯的原因' })
  message: string;
}

export class OrderItemPriceDto {
  @ApiProperty({
    description:
      '每份單價，含客製選項、加購、套餐加價與自備杯折抵；品項或選項目前無法點選（自取以外的模式含現在不在供應時段）時為 null，送單會被拒絕。限購等跨品項的檢查在送單時才做，所以不是 null 也可能被拒絕',
    nullable: true,
    type: String,
  })
  unitPrice: string | null;

  @ApiProperty({
    description: 'unitPrice × quantity；unitPrice 為 null 時為 null',
    nullable: true,
    type: String,
  })
  amount: string | null;

  @ApiProperty({
    description: 'unitPrice 為 null 的原因；能計價時為 null',
    nullable: true,
    type: OrderItemUnavailableDto,
  })
  unavailable: OrderItemUnavailableDto | null;
}

export class OrderQuoteResponseDto {
  @ApiProperty({
    description: '順序與請求的 items 相同',
    type: [OrderItemPriceDto],
  })
  items: OrderItemPriceDto[];

  @ApiProperty({
    description:
      '可計價品項的 amount 合計，四捨五入到整數；不含優惠券與點數折抵',
  })
  subtotal: string;
}
