import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate } from 'class-validator';

export class UnseenVouchersDto {
  @ApiProperty({
    description:
      '上次查看「我的券」之後，新拿到或剛進入 7 天內到期的優惠券中，7 天內到期的張數',
  })
  expiringSoonCount: number;

  @ApiProperty({
    description:
      '上次查看「我的券」之後新拿到的優惠券張數（不含 7 天內到期的），加上剛發好的寄杯與餐券購買筆數',
  })
  newCount: number;
}

export class ViewVouchersDto {
  @ApiProperty({
    description: '畫面上的資料是什麼時候讀的；之後才有的券仍算還沒看過',
  })
  @Type(() => Date)
  @IsDate()
  viewedAt: Date;
}
