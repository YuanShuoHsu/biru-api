import { ApiProperty, PickType } from '@nestjs/swagger';

import {
  CHECKOUT_PAYMENT_METHODS,
  type CheckoutPaymentMethod,
} from '../../db/schema/orders.js';

import {
  type PaymentUnavailableReason,
  paymentUnavailableReasons,
} from '../payment-availability.js';

import { CreateOrderDto } from './create-order.dto.js';

export class PaymentAvailabilityQueryDto extends PickType(CreateOrderDto, [
  'mode',
]) {}

export class PaymentAvailabilityResponseDto {
  @ApiProperty({ enum: CHECKOUT_PAYMENT_METHODS })
  paymentMethod: CheckoutPaymentMethod;

  @ApiProperty({
    description: '不能使用的原因，可以使用時為 null',
    enum: paymentUnavailableReasons,
    nullable: true,
  })
  unavailableReason: PaymentUnavailableReason | null;
}
