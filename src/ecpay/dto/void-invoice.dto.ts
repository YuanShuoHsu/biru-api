import {
  Equals,
  IsOptional,
  IsString,
  Length,
  ValidateNested,
} from 'class-validator';

import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';

import { CreateOrderInvoiceDto } from '../../orders/dto/create-order.dto.js';

export class ReissueInvoiceDto extends OmitType(CreateOrderInvoiceDto, [
  'email',
] as const) {}

export class VoidInvoiceDto {
  // https://law-out.mof.gov.tw/LawContent.aspx?id=FL041411
  @ApiProperty({
    description: '買受人已同意作廢（與重新開立）；必須為 true，並記下時間',
    enum: [true],
  })
  @Equals(true)
  buyerConsented: true;

  @ApiProperty({ description: '作廢原因', maxLength: 20 })
  @IsString()
  @Length(1, 20)
  reason: string;

  @ApiPropertyOptional({
    description:
      '重新開立時改用的發票類型與買受人資料；省略則沿用作廢那張的。訂單已取消或已全額退款時不會重新開立，帶了也不使用',
    type: ReissueInvoiceDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReissueInvoiceDto)
  invoice?: ReissueInvoiceDto;
}
