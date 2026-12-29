import { ApiProperty } from '@nestjs/swagger';

import { IsInt, IsString, Max, Min } from 'class-validator';

export class SaveAttendanceStoreTravelDto {
  @ApiProperty({ description: '另一間門市' })
  @IsString()
  organizationId: string;
  @ApiProperty({
    description: '兩間門市之間必要的交通時間（分鐘），同一天往返兩店時計入工時',
    minimum: 0,
    maximum: 240,
  })
  @IsInt()
  @Min(0)
  @Max(240)
  minutes: number;
}

export class AttendanceStoreTravelResponseDto {
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;
  @ApiProperty({
    description: '還沒設定時為 null',
    nullable: true,
    type: Number,
  })
  minutes: number | null;
}
