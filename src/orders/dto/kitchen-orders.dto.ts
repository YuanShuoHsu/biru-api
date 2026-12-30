import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

import { type OrderStatus, orderStatusEnum } from '../../db/schema/orders.js';

import { AdminOrderResponseDto } from './admin-order-response.dto.js';
import { OrderItemResponseDto } from './order-response.dto.js';

export class KitchenOrdersQueryDto {
  @ApiPropertyOptional({
    description:
      '只列這個工作站負責的品項（品項的工作站，沒有則沿上層分類找；都沒有或品項已刪除時每個工作站都列；套餐看選到的每個品項，套餐本身有設工作站時也列在那一站），沒有品項的訂單不列',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  stationId?: string;
}

class KitchenOrderItemDto extends OrderItemResponseDto {
  @ApiProperty({ description: '已退款的數量，等於點餐數量時不必製作' })
  refundedQuantity: number;

  @ApiProperty({
    description:
      '已按完成；指定工作站時只看這一站要做的部分，其他站還沒做完也算完成',
  })
  isPrepared: boolean;

  @ApiProperty({
    description:
      '指定工作站時，主品項與套餐選項中由其他工作站製作的 menuItemId；沒指定工作站時為空',
    type: [String],
  })
  otherStationMenuItemIds: string[];
}

export class KitchenPreparationDto {
  @ApiPropertyOptional({
    description: '哪個工作站做好了；沒給就是整張訂單',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  stationId?: string;
}

export class KitchenPreparationResponseDto {
  @ApiProperty({
    description: '每個工作站都完成時為 OrderPickupAvailable',
    enum: orderStatusEnum.enumValues,
    enumName: 'OrderStatus',
  })
  orderStatus: OrderStatus;
}

export class KitchenOrderResponseDto extends OmitType(AdminOrderResponseDto, [
  'items',
] as const) {
  @ApiProperty({ type: [KitchenOrderItemDto] })
  items: KitchenOrderItemDto[];
}
