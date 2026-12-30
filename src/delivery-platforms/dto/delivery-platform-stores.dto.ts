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

  @ApiProperty({
    description: '開啟後才會接這個平台的訂單，並把菜單、售完與營業時間同步過去',
  })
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

  @ApiProperty({
    description: '上次成功送出菜單或售完狀態的時間；還沒送過時為 null',
    type: Date,
    nullable: true,
  })
  menuSyncedAt: Date | null;

  @ApiProperty({
    description: '最近一次同步失敗的原因，會自動重試；沒有失敗時為 null',
    type: String,
    nullable: true,
  })
  menuSyncError: string | null;
}
