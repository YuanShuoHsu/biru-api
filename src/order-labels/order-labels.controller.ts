import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  LabelSizeDto,
  OrderLabelPreviewDto,
  OrderLabelsDto,
  OrderLabelSettingDto,
  PrintOrderLabelsDto,
} from './dto/order-label.dto.js';
import { OrderLabelsService } from './order-labels.service.js';

@ApiTags('orders')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug')
export class OrderLabelsController {
  constructor(private readonly orderLabelsService: OrderLabelsService) {}

  @Get('order-label-setting')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOkResponse({ type: OrderLabelSettingDto })
  @ApiOperation({ summary: '門市的外帶杯貼設定' })
  setting(
    @OrganizationId() organizationId: string,
  ): Promise<OrderLabelSettingDto> {
    return this.orderLabelsService.setting(organizationId);
  }

  @Put('order-label-setting')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit({
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'orderLabelSetting', ownerColumn: 'organizationId' },
  })
  @ApiOkResponse({ type: OrderLabelSettingDto })
  @ApiOperation({ summary: '設定外帶杯貼的尺寸與是否自動列印' })
  updateSetting(
    @OrganizationId() organizationId: string,
    @Body() dto: OrderLabelSettingDto,
  ): Promise<OrderLabelSettingDto> {
    return this.orderLabelsService.updateSetting(organizationId, dto);
  }

  @Get('order-label-setting/preview')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOkResponse({ type: OrderLabelPreviewDto })
  @ApiOperation({ summary: '以指定尺寸預覽範例杯貼' })
  preview(@Query() size: LabelSizeDto): OrderLabelPreviewDto {
    return this.orderLabelsService.preview(size);
  }

  @Get('orders/:orderId/labels')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: OrderLabelsDto })
  @ApiOperation({ summary: '訂單的杯貼與列印狀態；內用或還沒開始製作的為空' })
  list(
    @OrganizationId() organizationId: string,
    @Param('orderId') orderId: string,
  ): Promise<OrderLabelsDto> {
    return this.orderLabelsService.list(organizationId, orderId);
  }

  @Post('orders/:orderId/labels/print')
  @HttpCode(204)
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({ summary: '補印杯貼；還在排隊或列印中的不會多印' })
  print(
    @OrganizationId() organizationId: string,
    @Param('orderId') orderId: string,
    @Body() { labels }: PrintOrderLabelsDto,
  ): Promise<void> {
    return this.orderLabelsService.reprint(organizationId, orderId, labels);
  }
}
