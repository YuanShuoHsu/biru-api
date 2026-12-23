import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  TakeawayPackagingResponseDto,
  UpdateTakeawayPackagingDto,
} from './dto/takeaway-packaging.dto.js';
import { TakeawayPackagingService } from './takeaway-packaging.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/takeaway-packaging')
export class TakeawayPackagingController {
  constructor(
    private readonly takeawayPackagingService: TakeawayPackagingService,
  ) {}

  @Get()
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢外帶包材',
    description: '列出客人點得到的冷熱、杯型與封口組合，加上已經設定的組合',
  })
  @ApiOkResponse({ type: [TakeawayPackagingResponseDto] })
  findAll(
    @OrganizationId() organizationId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<TakeawayPackagingResponseDto[]> {
    return this.takeawayPackagingService.findAll(
      organizationId,
      canReadPurchasing,
    );
  }

  @Put()
  @Roles({ inventory: ['update'] }, 'organizationSlug')
  @Audit({
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'takeawayPackaging', ownerColumn: 'organizationId' },
  })
  @ApiOperation({ summary: '整組取代外帶包材' })
  replaceAll(
    @OrganizationId() organizationId: string,
    @Body() { items }: UpdateTakeawayPackagingDto,
  ): Promise<void> {
    return this.takeawayPackagingService.replaceAll(organizationId, items);
  }
}
