import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class RedeemPointsDto {
  @ApiProperty()
  @IsString()
  couponId: string;

  @ApiPropertyOptional({
    description: '顧客確認時看到的貓罐頭；與目前的 pointsCost 不同就拒絕兌換',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  pointsCost?: number;
}
