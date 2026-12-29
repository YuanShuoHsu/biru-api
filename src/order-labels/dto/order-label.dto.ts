import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { ApiProperty } from '@nestjs/swagger';

import {
  printJobStatusEnum,
  type PrintJobStatus,
} from '../../db/schema/printers.js';

export class LabelSizeDto {
  @ApiProperty({ description: '標籤寬度（mm）' })
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(54)
  widthMm: number;

  @ApiProperty({ description: '標籤高度（mm）' })
  @Type(() => Number)
  @IsInt()
  @Min(25)
  @Max(80)
  heightMm: number;
}

export class OrderLabelSettingDto extends LabelSizeDto {
  @ApiProperty({ description: '訂單開始製作時自動列印' })
  @IsBoolean()
  autoPrint: boolean;
}

export class OrderLabelPreviewDto {
  @ApiProperty({ description: '範例杯貼的 PNG（data URL），與實際列印相同' })
  image: string;
}

export class OrderLabelKeyDto {
  @IsString() @IsNotEmpty() orderItemId: string;

  @ApiProperty({ description: '0 為品項本身，n 為第 n 個加購或套餐選項' })
  @IsInt()
  @Min(0)
  part: number;

  @ApiProperty({ description: '同一品項的第幾份' })
  @IsInt()
  @Min(1)
  unit: number;
}

export class OrderLabelDto extends OrderLabelKeyDto {
  @ApiProperty({ description: '整張訂單的第幾張' }) index: number;
  @ApiProperty({ description: '整張訂單的總張數' }) count: number;
  name: string;
  details: string[];
  @ApiProperty({
    description: '最近一次列印的狀態，還沒印過為 null',
    enum: printJobStatusEnum.enumValues,
    enumName: 'PrintJobStatus',
    nullable: true,
  })
  status: PrintJobStatus | null;
}

export class OrderLabelsDto {
  @ApiProperty({ description: '門市已設定標籤機' }) configured: boolean;
  @ApiProperty({ description: '有標籤機在線' }) online: boolean;
  labels: OrderLabelDto[];
}

export class PrintOrderLabelsDto {
  @ApiProperty({
    description: '要補印的杯貼；不帶則整張訂單',
    required: false,
    type: [OrderLabelKeyDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => OrderLabelKeyDto)
  labels?: OrderLabelKeyDto[];
}
