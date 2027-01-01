import { ApiProperty } from '@nestjs/swagger';

import { DAYS, type Day } from '../../common/utils/opening-hours.js';

export class HourlyAverageDto {
  @ApiProperty({ enum: DAYS, enumName: 'OpeningHoursDay' })
  day: Day;

  @ApiProperty({ description: '門市時區小時 0–23' })
  hour: number;

  @ApiProperty({ description: '這個星期幾的這個小時平均每次營業的訂單數' })
  averageOrders: number;

  @ApiProperty({ description: '是否在 suggestedHours 內' })
  isOffPeak: boolean;
}

export class OffPeakHoursResponseDto {
  @ApiProperty({ description: '統計的第一天（門市時區 YYYY-MM-DD）' })
  since: string;

  @ApiProperty({ description: '統計的最後一天（門市時區 YYYY-MM-DD，含）' })
  until: string;

  @ApiProperty({
    description:
      '整個小時都在營業、且至少營業過 4 次的星期與小時；訂單依下單時間計，不含員工訂單與購買寄杯與餐券',
    type: [HourlyAverageDto],
  })
  hours: HourlyAverageDto[];

  @ApiProperty({
    description: '上述時段平均每小時的訂單數；沒有時段時為 null',
    nullable: true,
    type: Number,
  })
  averageOrders: number | null;

  @ApiProperty({ description: '訂單是否多到足以判斷離峰' })
  hasEnoughData: boolean;

  @ApiProperty({
    description:
      '單量不到平均一半、連續至少 2 小時的時段，格式與促銷的 availableHours 相同；資料不足或沒有離峰時為 null',
    nullable: true,
    type: String,
  })
  suggestedHours: string | null;
}
