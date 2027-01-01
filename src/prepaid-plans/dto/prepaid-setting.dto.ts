import { ApiProperty } from '@nestjs/swagger';

import { IsString, ValidateIf } from 'class-validator';

export class PrepaidSettingResponseDto {
  @ApiProperty({
    description:
      '寄杯與餐券的發票與款項掛在哪間門市名下；null 或 canSell 為 false 時不能販售',
    nullable: true,
    type: String,
  })
  invoiceOrganizationId: string | null;

  @ApiProperty({
    description:
      '現在能不能販售：已設定發票門市，該門市是用品牌特店收款的直營門市，而且沒有歇業',
  })
  canSell: boolean;
}

export class UpdatePrepaidSettingDto {
  @ApiProperty({
    description: '以品牌特店收款的直營門市；null 表示停止販售所有方案',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  invoiceOrganizationId: string | null;
}
