import { ApiProperty, PickType } from '@nestjs/swagger';

export class PointSettingResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '消費多少元換 1 點（全品牌固定）' })
  amountPerPoint: number;
  @ApiProperty({ nullable: true, type: String })
  accountingValuePerPoint: string | null;
  @ApiProperty() updatedAt: Date;
}

export class PublicPointSettingResponseDto extends PickType(
  PointSettingResponseDto,
  ['amountPerPoint'] as const,
) {}
