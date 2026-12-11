import { ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';

import { QuantitativeValuePatchDto } from './create-offer.dto.js';

export class ModifierStockDto {
  @ApiPropertyOptional({
    type: QuantitativeValuePatchDto,
    description:
      '當日剩餘數量；null 代表不限量。更新時只改有帶的欄位，欄位為 null 時移除',
    nullable: true,
  })
  @IsOptional()
  @Type(() => QuantitativeValuePatchDto)
  @ValidateNested()
  inventoryLevel?: QuantitativeValuePatchDto | null;

  @ApiPropertyOptional({
    description:
      '每日限量；每個營業日開始時（門市前一天打烊到當天開店的中點，沒有打烊空檔時為台灣時間 04:00）把剩餘數量恢復為此數。null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  dailyLimit?: number | null;
}
