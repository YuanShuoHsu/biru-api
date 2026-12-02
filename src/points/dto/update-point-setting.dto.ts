import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdatePointSettingDto {
  @ApiPropertyOptional({
    description: '每點的會計價值（元），只用於對帳',
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999.99)
  accountingValuePerPoint?: number | null;
}
