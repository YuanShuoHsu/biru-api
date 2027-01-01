import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import { CreateOrderItemDto } from '../../orders/dto/create-order.dto.js';

export class ValidateCouponDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  code: string;

  @ApiProperty({ type: [CreateOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items: CreateOrderItemDto[];

  @ApiProperty({ enum: orderModeEnum.enumValues })
  @IsEnum(orderModeEnum.enumValues)
  mode: OrderMode;

  @ApiPropertyOptional({
    description:
      '點餐平板核銷會員條碼取得的授權：以該會員的優惠券驗證。只能在取得它的平板使用，items 與 mode 須與核銷時相同',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memberGrantId?: string;
}

export class ValidateCouponResponseDto {
  @ApiProperty() code: string;
  @ApiProperty({ description: '優惠券折抵；不含 ownCupDiscount' })
  discount: string;
  @ApiProperty({
    description:
      '用寄杯與餐券的品項自備杯、套用優惠券後還能從其他應付金額折的 5 元',
  })
  ownCupDiscount: string;
  @ApiProperty() subtotal: string;
  @ApiProperty() total: string;
}
