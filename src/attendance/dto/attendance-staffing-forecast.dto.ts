import { ApiProperty } from '@nestjs/swagger';

import { IsISO8601, Matches } from 'class-validator';

import {
  STAFFING_DATA_SOURCES,
  type StaffingDataSource,
} from '../staffing-demand.js';

export class AttendanceStaffingForecastQueryDto {
  @ApiProperty({
    description: '預測週第一天（YYYY-MM-DD），往後 7 天為預測範圍',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  week: string;
}

class AttendanceStaffingTeamResponseDto {
  @ApiProperty() teamId: string;
  @ApiProperty() teamName: string;
  @ApiProperty() staff: number;
  @ApiProperty({
    description:
      '這小時已排的人數，以扣掉休息與已核准請假的排定工時計（在班半小時算 0.5 人）',
  })
  scheduledStaff: number;
}

class AttendanceStaffingHourResponseDto {
  @ApiProperty() startsAt: Date;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: '沒有門市或全品牌資料時為 null，只排最低人數',
  })
  forecastOrders: number | null;
  @ApiProperty({ enum: STAFFING_DATA_SOURCES, enumName: 'StaffingDataSource' })
  forecastSource: StaffingDataSource;
  @ApiProperty({ description: '每人每小時可完成的單量' })
  ordersPerStaff: number;
  @ApiProperty({ enum: STAFFING_DATA_SOURCES, enumName: 'StaffingDataSource' })
  capacitySource: StaffingDataSource;
  @ApiProperty() requiredStaff: number;
  @ApiProperty({
    description:
      '這小時已排的人數，以扣掉休息與已核准請假的排定工時計（在班半小時算 0.5 人）；含沒有指定團隊的班',
  })
  scheduledStaff: number;
  @ApiProperty({ isArray: true, type: AttendanceStaffingTeamResponseDto })
  teams: AttendanceStaffingTeamResponseDto[];
}

class AttendanceStaffingDayResponseDto {
  @ApiProperty() date: string;
  @ApiProperty({ isArray: true, type: AttendanceStaffingHourResponseDto })
  hours: AttendanceStaffingHourResponseDto[];
}

export class AttendanceStaffingForecastResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceStaffingDayResponseDto })
  days: AttendanceStaffingDayResponseDto[];
}
