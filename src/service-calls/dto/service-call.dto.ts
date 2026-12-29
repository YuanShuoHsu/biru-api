import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

import {
  SERVICE_CALL_ACTIVE_STATUSES,
  type ServiceCallActiveStatus,
  type ServiceCallType,
  serviceCallTypeEnum,
} from '../../db/schema/service-calls.js';
import {
  STORE_LAYOUT_FLOORS,
  type StoreLayoutFloor,
} from '../../db/schema/store-layout.js';

export class CreateServiceCallDto {
  @ApiProperty({
    enum: serviceCallTypeEnum.enumValues,
    enumName: 'ServiceCallType',
  })
  @IsIn(serviceCallTypeEnum.enumValues)
  type: ServiceCallType;
}

export class TableServiceCallDto {
  @ApiProperty({
    enum: serviceCallTypeEnum.enumValues,
    enumName: 'ServiceCallType',
  })
  type: ServiceCallType;

  @ApiProperty({
    enum: SERVICE_CALL_ACTIVE_STATUSES,
    enumName: 'ServiceCallActiveStatus',
  })
  status: ServiceCallActiveStatus;
}

export class TableServiceCallsResponseDto {
  @ApiProperty({ description: '掃描的桌上 QR code 所屬的桌號' })
  tableNumber: number;

  @ApiProperty({ description: '門市現在是否營業，非營業時間不接受呼叫' })
  isOpen: boolean;

  @ApiProperty({
    description: '這張桌還沒結束的呼叫，每種需求最多一筆',
    type: [TableServiceCallDto],
  })
  calls: TableServiceCallDto[];
}

export class ServiceCallResponseDto extends TableServiceCallDto {
  @ApiProperty() id: string;
  @ApiProperty() tableNumber: number;

  @ApiProperty({
    description: '門市配置圖上這張桌所在的樓層，配置圖沒有這張桌時為 null',
    enum: STORE_LAYOUT_FLOORS,
    enumName: 'StoreLayoutFloor',
    nullable: true,
  })
  floor: StoreLayoutFloor | null;

  @ApiProperty() createdAt: Date;

  @ApiProperty({ nullable: true, type: Date })
  acceptedAt: Date | null;

  @ApiProperty({ nullable: true, type: String })
  acceptedByName: string | null;

  @ApiProperty({ nullable: true, type: String })
  acceptedByEmail: string | null;
}
