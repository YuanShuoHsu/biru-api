import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreateIngredientIncidentDto,
  IngredientIncidentListResponseDto,
  IngredientIncidentQueryDto,
  IngredientIncidentResponseDto,
  UpdateIngredientIncidentDto,
} from './dto/ingredient-incident.dto.js';
import {
  IngredientLotEntryListDto,
  IngredientLotSearchQueryDto,
  LotTraceQueryDto,
  LotTraceResponseDto,
  LotTraceScopeQueryDto,
  OrderLotTraceResponseDto,
} from './dto/ingredient-trace.dto.js';
import { IngredientIncidentsService } from './ingredient-incidents.service.js';
import { IngredientTraceCsvService } from './ingredient-trace-csv.service.js';
import { IngredientTraceService } from './ingredient-trace.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug')
export class IngredientTraceController {
  constructor(
    private readonly ingredientIncidentsService: IngredientIncidentsService,
    private readonly ingredientTraceCsvService: IngredientTraceCsvService,
    private readonly ingredientTraceService: IngredientTraceService,
  ) {}

  @Get('ingredient-lots')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢進貨、製作與入帳的批次，含已用完的' })
  @ApiOkResponse({ type: IngredientLotEntryListDto })
  findLotEntries(
    @OrganizationId() organizationId: string,
    @Query() query: IngredientLotSearchQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<IngredientLotEntryListDto> {
    return this.ingredientTraceService.findLotEntries(query, {
      canReadPurchasing,
      organizationId,
    });
  }

  @Get('ingredient-lots/:lotId/orders')
  @Roles({ inventory: ['read'], order: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '從一批食材查可能用到的訂單',
    description:
      '依先到期先用推算，不是確定用到；含經由自製食材用到的，取消或退回的扣量不列入',
  })
  @ApiOkResponse({ type: LotTraceResponseDto })
  traceLot(
    @OrganizationId() organizationId: string,
    @Param('lotId') lotId: string,
    @Query() query: LotTraceQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<LotTraceResponseDto> {
    return this.ingredientTraceService.traceLot(
      organizationId,
      lotId,
      query,
      canReadPurchasing,
    );
  }

  @Get('ingredient-lots/:lotId/orders/export.csv')
  @Roles({ inventory: ['read'], order: ['export'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出可能用到這批食材的訂單 CSV，不含顧客個資' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportLotOrders(
    @OrganizationId() organizationId: string,
    @Param('lotId') lotId: string,
    @Query() { scope }: LotTraceScopeQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.ingredientTraceCsvService.orders(
      organizationId,
      lotId,
      scope,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="ingredient-lot-orders.csv"',
    });
  }

  @Get('orders/:orderId/ingredient-lots')
  @Roles({ inventory: ['read'], order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '從一筆訂單查可能用到的食材批次' })
  @ApiOkResponse({ type: OrderLotTraceResponseDto })
  traceOrder(
    @OrganizationId() organizationId: string,
    @Param('orderId') orderId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<OrderLotTraceResponseDto> {
    return this.ingredientTraceService.traceOrder(
      organizationId,
      orderId,
      canReadPurchasing,
    );
  }

  @Get('ingredient-incidents')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢問題食材的處理紀錄，新的在前' })
  @ApiOkResponse({ type: IngredientIncidentListResponseDto })
  findIncidents(
    @OrganizationId() organizationId: string,
    @Query() query: IngredientIncidentQueryDto,
  ): Promise<IngredientIncidentListResponseDto> {
    return this.ingredientIncidentsService.findAll(organizationId, query);
  }

  @Post('ingredient-incidents')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @Audit('ingredientIncident', { response: true })
  @ApiOperation({ summary: '建立問題食材的處理紀錄' })
  @ApiCreatedResponse({ type: IngredientIncidentResponseDto })
  createIncident(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateIngredientIncidentDto,
    @Session() session: UserSession,
  ): Promise<IngredientIncidentResponseDto> {
    return this.ingredientIncidentsService.create(
      organizationId,
      dto,
      session.user.id,
    );
  }

  @Patch('ingredient-incidents/:incidentId')
  @Roles({ inventory: ['update'] }, 'organizationSlug')
  @Audit('ingredientIncident', { param: 'incidentId' })
  @ApiOperation({ summary: '更新處理方式，或結案、重新開啟' })
  @ApiOkResponse({ type: IngredientIncidentResponseDto })
  updateIncident(
    @OrganizationId() organizationId: string,
    @Param('incidentId') incidentId: string,
    @Body() dto: UpdateIngredientIncidentDto,
    @Session() session: UserSession,
  ): Promise<IngredientIncidentResponseDto> {
    return this.ingredientIncidentsService.update(
      organizationId,
      incidentId,
      dto,
      session.user.id,
    );
  }
}

@ApiTags('inventory')
@UseGuards(AdminGuard)
@Controller('ingredient-lots')
export class AdminIngredientTraceController {
  constructor(
    private readonly ingredientTraceService: IngredientTraceService,
  ) {}

  @Get()
  @ApiOperation({ summary: '跨門市查詢食材批次，可用供應商批號搜尋' })
  @ApiOkResponse({ type: IngredientLotEntryListDto })
  findLotEntries(
    @Query() query: IngredientLotSearchQueryDto,
  ): Promise<IngredientLotEntryListDto> {
    return this.ingredientTraceService.findLotEntries(query, {
      canReadPurchasing: true,
    });
  }
}
