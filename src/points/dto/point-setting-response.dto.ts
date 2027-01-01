import { ApiProperty, PickType } from '@nestjs/swagger';

export class PointSettingResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '消費多少元換 1 個貓罐頭（全品牌固定）' })
  amountPerPoint: number;
  @ApiProperty({ description: 'amountPerPoint 的幣別', example: 'TWD' })
  currency: string;
  @ApiProperty({ nullable: true, type: String })
  accountingValuePerPoint: string | null;
  @ApiProperty() updatedAt: Date;
}

export class PublicPointSettingResponseDto extends PickType(
  PointSettingResponseDto,
  ['amountPerPoint', 'currency'] as const,
) {}
