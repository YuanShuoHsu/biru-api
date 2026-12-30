import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreatedInventoryTransferResponseDto,
  CreateInventoryTransferDto,
  InventoryTransferListResponseDto,
  InventoryTransferPaginationQueryDto,
  InventoryTransferResponseDto,
  InventoryTransferStoreDto,
  ReceiveInventoryTransferDto,
} from './dto/inventory-transfer.dto.js';
import { InventoryTransfersService } from './inventory-transfers.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/inventory/transfers')
export class InventoryTransfersController {
  constructor(
    private readonly inventoryTransfersService: InventoryTransfersService,
  ) {}

  @Get()
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢這間門市調出與調入的調撥單' })
  @ApiOkResponse({ type: InventoryTransferListResponseDto })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: InventoryTransferPaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryTransferListResponseDto> {
    return this.inventoryTransfersService.findAll(
      organizationId,
      query,
      canReadPurchasing,
    );
  }

  @Get('stores')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '列出可以調入的其他門市，含尚未開幕的' })
  @ApiOkResponse({ type: [InventoryTransferStoreDto] })
  findStores(
    @OrganizationId() organizationId: string,
  ): Promise<InventoryTransferStoreDto[]> {
    return this.inventoryTransfersService.findStores(organizationId);
  }

  @Get(':transferId')
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢一張調撥單' })
  @ApiOkResponse({ type: InventoryTransferResponseDto })
  findOne(
    @OrganizationId() organizationId: string,
    @Param('transferId') transferId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryTransferResponseDto> {
    return this.inventoryTransfersService.findOne(
      organizationId,
      transferId,
      canReadPurchasing,
    );
  }

  @Post()
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiHeader({
    description: '同一張調撥單重試請帶同一把鍵，重送會回傳既有調撥單',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '調出食材：立即扣這間門市的庫存，等對方點收' })
  @ApiCreatedResponse({ type: CreatedInventoryTransferResponseDto })
  send(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateInventoryTransferDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<CreatedInventoryTransferResponseDto> {
    return this.inventoryTransfersService.send(
      organizationId,
      dto,
      idempotencyKey,
      canReadPurchasing,
      session.user.id,
    );
  }

  @Post(':transferId/receive')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '點收調入的食材：沿用調出批次的到期日、供應商批號與進價',
  })
  @ApiCreatedResponse({ type: InventoryTransferResponseDto })
  receive(
    @OrganizationId() organizationId: string,
    @Param('transferId') transferId: string,
    @Body() dto: ReceiveInventoryTransferDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransferResponseDto> {
    return this.inventoryTransfersService.receive(
      organizationId,
      transferId,
      dto,
      canReadPurchasing,
      session.user.id,
    );
  }

  @Post(':transferId/cancel')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '調出門市取消還沒點收的調撥單，庫存退回原批次' })
  @ApiCreatedResponse({ type: InventoryTransferResponseDto })
  cancel(
    @OrganizationId() organizationId: string,
    @Param('transferId') transferId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransferResponseDto> {
    return this.inventoryTransfersService.cancel(
      organizationId,
      transferId,
      canReadPurchasing,
      session.user.id,
    );
  }
}
