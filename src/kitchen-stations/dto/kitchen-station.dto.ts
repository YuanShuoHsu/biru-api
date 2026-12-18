import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class CreateKitchenStationDto {
  @ApiProperty({ example: '吧台' })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(50)
  name: string;
}

export class UpdateKitchenStationDto extends CreateKitchenStationDto {}

export class KitchenStationResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() sortOrder: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}
