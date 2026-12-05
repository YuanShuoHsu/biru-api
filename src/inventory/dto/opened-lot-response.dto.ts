import { ApiProperty } from '@nestjs/swagger';

export class OpenedLotResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({
    description: '開封後的到期日（YYYY-MM-DD，台灣日期）',
    nullable: true,
    type: String,
  })
  expiresOn: string | null;
  @ApiProperty() openedAt: Date;
  @ApiProperty({ description: '這個開封包裝的剩餘量（基準單位）' })
  remaining: string;
}
