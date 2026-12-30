import { ApiProperty, PickType } from '@nestjs/swagger';

import {
  CHECKOUT_PAYMENT_METHODS,
  type CheckoutPaymentMethod,
} from '../../db/schema/orders.js';

import { CreateOrderInvoiceDto } from './create-order.dto.js';

export class CheckoutDefaultsInvoiceDto extends PickType(
  CreateOrderInvoiceDto,
  [
    'carrierNum',
    'carrierType',
    'customerAddr',
    'customerIdentifier',
    'customerName',
    'donateCode',
    'type',
  ] as const,
) {}

export class CheckoutDefaultsDto {
  @ApiProperty({
    description: '上一張訂單的發票開立方式；沒有可沿用的為 null',
    nullable: true,
    type: CheckoutDefaultsInvoiceDto,
  })
  invoice: CheckoutDefaultsInvoiceDto | null;

  @ApiProperty({
    description: '上一張訂單的付款方式；沒有可沿用的為 null',
    enum: CHECKOUT_PAYMENT_METHODS,
    nullable: true,
  })
  payment: CheckoutPaymentMethod | null;
}
