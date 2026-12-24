import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import {
  Audit,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { IdsDto } from '../common/dto/ids.dto.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { DiningTablesService } from './dining-tables.service.js';
import {
  CreateDiningTableCombinationDto,
  CreateDiningTablesDto,
  DiningTableHasReservationsResponseDto,
  DiningTablesResponseDto,
  UpdateDiningTablesDto,
} from './dto/dining-table.dto.js';

const organizationAudit = (
  table: 'diningTable' | 'diningTableCombination' | 'storeLayout',
): AuditTarget => ({
  resource: 'organization',
  idSource: { column: 'organizationId', organization: true },
  via: { table, ownerColumn: 'organizationId' },
  action: 'update',
});

@ApiTags('dining-tables')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/dining-tables')
export class DiningTablesController {
  constructor(private readonly diningTablesService: DiningTablesService) {}

  @Get()
  @Roles({ diningTable: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: DiningTablesResponseDto })
  @ApiOperation({ summary: '門市的內用桌位與可併桌的組合' })
  findAll(
    @OrganizationId() organizationId: string,
  ): Promise<DiningTablesResponseDto> {
    return this.diningTablesService.findAll(organizationId);
  }

  @Post()
  @HttpCode(204)
  @Roles({ diningTable: ['create'] }, 'organizationSlug')
  @Audit(organizationAudit('diningTable'))
  @ApiNoContentResponse()
  @ApiOperation({ summary: '新增桌位，可一次新增多個人數範圍相同的桌號' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateDiningTablesDto,
  ): Promise<void> {
    return this.diningTablesService.create(organizationId, dto);
  }

  @Patch()
  @HttpCode(204)
  @Roles({ diningTable: ['update'] }, 'organizationSlug')
  @Audit(organizationAudit('diningTable'))
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '一次修改多張桌的人數範圍',
    description: '只影響之後的訂位，已成立的訂位不重新排桌',
  })
  update(
    @OrganizationId() organizationId: string,
    @Body() dto: UpdateDiningTablesDto,
  ): Promise<void> {
    return this.diningTablesService.update(organizationId, dto);
  }

  @Delete()
  @HttpCode(204)
  @Roles({ diningTable: ['delete'] }, 'organizationSlug')
  @Audit(
    organizationAudit('diningTable'),
    organizationAudit('diningTableCombination'),
    organizationAudit('storeLayout'),
  )
  @ApiNoContentResponse()
  @ApiConflictResponse({
    description: '還有未結束的訂位，回傳受影響的訂位',
    type: DiningTableHasReservationsResponseDto,
  })
  @ApiOperation({
    summary: '刪除桌位',
    description:
      '包含這些桌號的併桌組合一起刪除，3D 配置只拿掉桌號、保留家具；還有未結束的訂位時拒絕',
  })
  remove(
    @OrganizationId() organizationId: string,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.diningTablesService.remove(organizationId, ids);
  }

  @Post('combinations')
  @HttpCode(204)
  @Roles({ diningTable: ['create'] }, 'organizationSlug')
  @Audit(organizationAudit('diningTableCombination'))
  @ApiNoContentResponse()
  @ApiOperation({ summary: '新增可以併桌的組合' })
  createCombination(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateDiningTableCombinationDto,
  ): Promise<void> {
    return this.diningTablesService.createCombination(organizationId, dto);
  }

  @Delete('combinations')
  @HttpCode(204)
  @Roles({ diningTable: ['delete'] }, 'organizationSlug')
  @Audit(organizationAudit('diningTableCombination'))
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除併桌組合，已成立的訂位不受影響' })
  removeCombinations(
    @OrganizationId() organizationId: string,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.diningTablesService.removeCombinations(organizationId, ids);
  }
}
