import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsEnum, ValidateIf } from 'class-validator';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';

export class UpdateItemAvailabilityDto {
  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(itemAvailabilityEnum.enumValues)
  availability?: ItemAvailability;
}
