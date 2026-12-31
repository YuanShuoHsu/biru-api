import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  IsDefined,
  IsInt,
  IsNumberString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { TICKETS_PER_ORDER_MAX } from '../../ecpay/services/ecpay-ticket.service.js';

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

  @ApiPropertyOptional({
    description: '買幾組，每組依方案給付費與贈送的張數；省略時為 1 組',
    maximum: TICKETS_PER_ORDER_MAX,
    minimum: 1,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(TICKETS_PER_ORDER_MAX)
  setQuantity?: number;

  @ApiPropertyOptional({
    description: '顧客確認時看到的每組付費張數；與方案目前的不同就拒絕購買',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  paidQuantity?: number;

  @ApiPropertyOptional({
    description: '顧客確認時看到的每組贈送張數；與方案目前的不同就拒絕購買',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  giftQuantity?: number;

  @ApiPropertyOptional({
    description: '顧客確認時看到的每張售價；與方案目前的不同就拒絕購買',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsNumberString()
  unitPrice?: string;
}
