import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

import {
  IsIn,
  IsInt,
  IsISO8601,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsDivisibleBy,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import {
  HYGIENE_TRAINING_CATEGORIES,
  type HygieneTrainingCategory,
} from '../../db/schema/attendance.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class SaveAttendanceHealthCheckDto {
  @ApiProperty({
    description: '醫療機構檢查合格的日期（YYYY-MM-DD），不得晚於今天',
  })
  @Matches(DATE)
  @IsISO8601({ strict: true })
  checkedOn: string;
}

export class AttendanceHealthCheckResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() checkedOn: string;
  @ApiProperty({
    type: Date,
    nullable: true,
    description: '登記錯誤而作廢的時間，作廢後不計入狀態',
  })
  voidedAt: Date | null;
  @ApiProperty() createdAt: Date;
}

export class SaveAttendanceHygieneTrainingDto {
  @ApiProperty({ description: '上課日期（YYYY-MM-DD），不得晚於今天' })
  @Matches(DATE)
  @IsISO8601({ strict: true })
  trainedOn: string;
  @ApiProperty({ description: '時數，以 30 分鐘為單位' })
  @IsInt()
  @Min(30)
  @Max(1440)
  @IsDivisibleBy(30)
  minutes: number;
  @ApiProperty({
    enum: HYGIENE_TRAINING_CATEGORIES,
    enumName: 'HygieneTrainingCategory',
    description: '新進訓練與在職每年的訓練分開累計',
  })
  @IsIn(HYGIENE_TRAINING_CATEGORIES)
  category: HygieneTrainingCategory;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(100) course: string;
  @ApiProperty({ description: '辦理單位，自行辦理時填講師' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  provider: string;
}

export class AttendanceHygieneTrainingResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() trainedOn: string;
  @ApiProperty() minutes: number;
  @ApiProperty({
    enum: HYGIENE_TRAINING_CATEGORIES,
    enumName: 'HygieneTrainingCategory',
  })
  category: HygieneTrainingCategory;
  @ApiProperty() course: string;
  @ApiProperty() provider: string;
  @ApiProperty({
    type: Date,
    nullable: true,
    description: '登記錯誤而作廢的時間，作廢後不計入時數',
  })
  voidedAt: Date | null;
  @ApiProperty() createdAt: Date;
}

export class HygieneTrainingMissedYearDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty() minutes: number;
}

export class AttendanceHygieneTrainingsResponseDto {
  @ApiProperty({ isArray: true, type: AttendanceHygieneTrainingResponseDto })
  data: AttendanceHygieneTrainingResponseDto[];
  @ApiProperty({
    isArray: true,
    type: HygieneTrainingMissedYearDto,
    description: '到職日起算、已結束且訓練未滿 3 小時的年度，補訓後仍保留',
  })
  missedYears: HygieneTrainingMissedYearDto[];
}
