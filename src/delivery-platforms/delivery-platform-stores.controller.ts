import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import {
  type DeliveryPlatform,
  deliveryPlatformEnum,
} from '../db/schema/delivery-platforms.js';
import { OrganizationMember } from '../menus/decorators/roles.decorator.js';

import { DeliveryPlatformStoresService } from './delivery-platform-stores.service.js';
import {
  DeliveryPlatformStoreDto,
  UpdateDeliveryPlatformStoreDto,
} from './dto/delivery-platform-stores.dto.js';

@ApiTags('organizations')
@UseGuards(AdminGuard)
@Controller('organizations/:organizationId/delivery-platforms')
export class DeliveryPlatformStoresController {
  constructor(
    private readonly deliveryPlatformStoresService: DeliveryPlatformStoresService,
  ) {}

  @Get()
  @ApiOperation({
    summary: '門市綁定的外送平台；只列出已設定金鑰的平台',
  })
  @ApiOkResponse({ type: [DeliveryPlatformStoreDto] })
  list(
    @Param('organizationId') organizationId: string,
  ): Promise<DeliveryPlatformStoreDto[]> {
    return this.deliveryPlatformStoresService.list(organizationId);
  }

  @Put(':platform')
  @OrganizationMember('organizationId')
  @Audit({
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'deliveryPlatformStore', ownerColumn: 'organizationId' },
    action: 'update',
  })
  @ApiOperation({ summary: '設定門市在外送平台的編號與是否接單' })
  @ApiParam({
    name: 'platform',
    enum: deliveryPlatformEnum.enumValues,
    enumName: 'DeliveryPlatform',
  })
  @ApiOkResponse({ type: [DeliveryPlatformStoreDto] })
  update(
    @Param('organizationId') organizationId: string,
    @Param('platform', new ParseEnumPipe(deliveryPlatformEnum.enumValues))
    platform: DeliveryPlatform,
    @Body() dto: UpdateDeliveryPlatformStoreDto,
  ): Promise<DeliveryPlatformStoreDto[]> {
    return this.deliveryPlatformStoresService.update(
      organizationId,
      platform,
      dto,
    );
  }
}
