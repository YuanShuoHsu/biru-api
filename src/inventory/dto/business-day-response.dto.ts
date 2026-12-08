import { ApiProperty } from '@nestjs/swagger';

import {
  BUSINESS_DAY_BASES,
  type BusinessDayBasis,
} from '../offer-daily-limit.js';

export class BusinessDayResponseDto {
  @ApiProperty({ description: '目前的營業日（YYYY-MM-DD，台灣日期）' })
  date: string;
  @ApiProperty() startsAt: Date;
  @ApiProperty({ description: '下一個營業日的開始時間' })
  endsAt: Date;
  @ApiProperty({
    description:
      '換日點的依據：打烊空檔的中點、門市或全品牌前 90 天訂單最少的整點，或預設的 04:00',
    enum: BUSINESS_DAY_BASES,
    enumName: 'BusinessDayBasis',
  })
  basis: BusinessDayBasis;
}
