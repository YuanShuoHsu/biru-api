import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

import { AdminOrderResponseDto } from './admin-order-response.dto.js';
import { OrderItemResponseDto } from './order-response.dto.js';

export class KitchenOrdersQueryDto {
  @ApiPropertyOptional({
    description:
      '只列這台工作單印表機所屬工作站負責的品項，沒有品項的訂單不列。與 stationId 並用時印表機要掛在該工作站上',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  printerId?: string;

  @ApiPropertyOptional({
    description:
      '只列這個工作站負責的品項（品項的工作站，沒有則沿上層分類找；都沒有或品項已刪除時每個工作站都列），沒有品項的訂單不列',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  stationId?: string;
}

class KitchenOrderItemDto extends OrderItemResponseDto {
  @ApiProperty({ description: '已退款的數量，等於點餐數量時不必製作' })
  refundedQuantity: number;
}

export class KitchenOrderResponseDto extends OmitType(AdminOrderResponseDto, [
  'items',
] as const) {
  @ApiProperty({ type: [KitchenOrderItemDto] })
  items: KitchenOrderItemDto[];
}
