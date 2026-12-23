import { ApiProperty } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsDefined, ValidateNested } from 'class-validator';

import {
  CreateOrderCustomerDto,
  CreateOrderInvoiceDto,
} from './create-order.dto.js';

export class CreatePrepaidPurchaseDto {
  @ApiProperty({
    description: '電子郵件與電話至少要有一項，綠界的付款欄位需要',
    type: CreateOrderCustomerDto,
  })
  @IsDefined()
  @ValidateNested()
  @Type(() => CreateOrderCustomerDto)
  customer: CreateOrderCustomerDto;

  @ApiProperty({ type: CreateOrderInvoiceDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CreateOrderInvoiceDto)
  invoice: CreateOrderInvoiceDto;
}
