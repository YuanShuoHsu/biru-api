import { ApiProperty } from '@nestjs/swagger';

import { IsBoolean, Matches } from 'class-validator';

import {
  type DeliveryPlatform,
  deliveryPlatformEnum,
} from '../../db/schema/delivery-platforms.js';

export class UpdateDeliveryPlatformStoreDto {
  @ApiProperty({ description: '平台給這間門市的編號' })
  @Matches(/^[\w.-]{1,100}$/)
  externalStoreId: string;

  @ApiProperty({ description: '開啟後才會接這個平台的訂單' })
  @IsBoolean()
  isEnabled: boolean;
}

export class DeliveryPlatformStoreDto {
  @ApiProperty({
    enum: deliveryPlatformEnum.enumValues,
    enumName: 'DeliveryPlatform',
  })
  platform: DeliveryPlatform;

  @ApiProperty({
    description: '還沒綁定時為 null',
    type: String,
    nullable: true,
  })
  externalStoreId: string | null;

  isEnabled: boolean;
}
