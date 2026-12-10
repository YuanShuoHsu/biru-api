import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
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
  CreateKitchenStationDto,
  KitchenStationResponseDto,
  UpdateKitchenStationDto,
} from './dto/kitchen-station.dto.js';
import { KitchenStationsService } from './kitchen-stations.service.js';

@ApiTags('kitchen-stations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/kitchen-stations')
export class KitchenStationsController {
  constructor(
    private readonly kitchenStationsService: KitchenStationsService,
  ) {}

  @Get()
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: [KitchenStationResponseDto] })
  @ApiOperation({ summary: '查詢門市的工作站' })
  findAll(
    @OrganizationId() organizationId: string,
  ): Promise<KitchenStationResponseDto[]> {
    return this.kitchenStationsService.findAll(organizationId);
  }

  @Post()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('kitchenStation', { response: true })
  @ApiCreatedResponse({ type: KitchenStationResponseDto })
  @ApiOperation({ summary: '新增工作站，排在最後' })
  create(
    @OrganizationId() organizationId: string,
    @Body() { name }: CreateKitchenStationDto,
  ): Promise<KitchenStationResponseDto> {
    return this.kitchenStationsService.create(organizationId, name);
  }

  @Patch(':stationId')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('kitchenStation', { param: 'stationId' })
  @ApiOkResponse({ type: KitchenStationResponseDto })
  @ApiOperation({ summary: '重新命名工作站' })
  rename(
    @OrganizationId() organizationId: string,
    @Param('stationId') stationId: string,
    @Body() { name }: UpdateKitchenStationDto,
  ): Promise<KitchenStationResponseDto> {
    return this.kitchenStationsService.rename(organizationId, stationId, name);
  }

  @Delete(':stationId')
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('kitchenStation', { param: 'stationId' })
  @ApiNoContentResponse()
  @ApiOperation({
    summary:
      '刪除工作站：分類與品項改為不指定工作站；仍有工作單印表機使用它時要先移除印表機',
  })
  remove(
    @OrganizationId() organizationId: string,
    @Param('stationId') stationId: string,
  ): Promise<void> {
    return this.kitchenStationsService.remove(organizationId, stationId);
  }
}
