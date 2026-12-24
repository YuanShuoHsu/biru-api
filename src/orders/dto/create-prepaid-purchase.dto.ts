import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  IsDefined,
  IsInt,
  IsNumberString,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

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
    description: '顧客確認時看到的付費張數；與方案目前的不同就拒絕購買',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  paidQuantity?: number;

  @ApiPropertyOptional({
    description: '顧客確認時看到的贈送張數；與方案目前的不同就拒絕購買',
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
