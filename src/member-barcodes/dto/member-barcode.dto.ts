import { ApiProperty } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';
import { CreateOrderItemDto } from '../../orders/dto/create-order.dto.js';

export class MemberBarcodeResponseDto {
  @ApiProperty({ description: '條碼內容' }) token: string;
  @ApiProperty({ description: '查詢這組條碼是否已使用時帶的識別值' })
  nonce: string;
  @ApiProperty() qrSvg: string;
  @ApiProperty() expiresAt: Date;
  @ApiProperty({ description: '倒數以它為準，不依賴手機的時鐘' })
  serverTime: Date;
}

export class MemberBarcodeStatusResponseDto {
  @ApiProperty({ nullable: true, type: Date }) usedAt: Date | null;
  @ApiProperty({
    description: '使用這組條碼的門市',
    nullable: true,
    type: String,
  })
  organizationName: string | null;
}

export class MemberGrantCartDto {
  @ApiProperty({ type: [CreateOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items: CreateOrderItemDto[];

  @ApiProperty({ enum: orderModeEnum.enumValues })
  @IsEnum(orderModeEnum.enumValues)
  mode: OrderMode;
}

export class RedeemMemberBarcodeDto extends MemberGrantCartDto {
  @ApiProperty({ description: '掃到的會員條碼內容' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  token: string;
}

export class TabletMemberGrantResponseDto {
  @ApiProperty({ description: '下單時帶的會員授權，只能用一次' }) id: string;
  @ApiProperty({ example: '許*碩', description: '遮蔽後的會員名稱' })
  memberName: string;
  @ApiProperty() expiresAt: Date;
}
