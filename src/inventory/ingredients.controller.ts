import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';

import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { MenuEventsInterceptor } from '../menus/interceptors/menu-events.interceptor.js';

import { CreateIngredientWasteDto } from './dto/create-ingredient-waste.dto.js';
import { UpdateIngredientDto } from './dto/create-ingredient.dto.js';
import { IngredientPriceHistoryQueryDto } from './dto/ingredient-price-history-query.dto.js';
import { IngredientPriceHistoryListResponseDto } from './dto/ingredient-price-history-response.dto.js';
import { IngredientPriceImpactResponseDto } from './dto/ingredient-price-impact-response.dto.js';
import { CreateInventoryTransactionDto } from './dto/create-inventory-transaction.dto.js';
import { HoldLotDto, ResolveHeldLotDto } from './dto/hold-lot.dto.js';
import { IngredientMenuItemDto } from './dto/ingredient-menu-item-response.dto.js';
import { IngredientLotResponseDto } from './dto/ingredient-lot-response.dto.js';
import { IngredientResponseDto } from './dto/ingredient-response.dto.js';
import {
  InventoryTransactionExportQueryDto,
  InventoryTransactionPaginationQueryDto,
} from './dto/inventory-transaction-pagination-query.dto.js';
import {
  InventoryTransactionListResponseDto,
  InventoryTransactionResponseDto,
  InventoryTransactionWithShortfallsResponseDto,
} from './dto/inventory-transaction-response.dto.js';
import { OpenedLotResponseDto } from './dto/opened-lot-response.dto.js';
import { IngredientPriceHistoryService } from './ingredient-price-history.service.js';
import { IngredientsService } from './ingredients.service.js';
import { InventoryTransactionCsvService } from './inventory-transaction-csv.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { MenuStockInterceptor } from './menu-stock.interceptor.js';

@ApiTags('inventory')
@UseInterceptors(MenuStockInterceptor)
@Controller('ingredients/:ingredientId')
export class IngredientsController {
  constructor(
    private readonly ingredientPriceHistoryService: IngredientPriceHistoryService,
    private readonly ingredientsService: IngredientsService,
    private readonly inventoryTransactionCsvService: InventoryTransactionCsvService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
  ) {}

  @Get()
  @Roles({ inventory: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '取得食材' })
  findOne(
    @Param('ingredientId') ingredientId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<IngredientResponseDto> {
    return this.ingredientsService.findOne(ingredientId, canReadPurchasing);
  }

  @Patch()
  @Roles({ inventory: ['update'] }, 'ingredientId')
  @UseInterceptors(MenuEventsInterceptor)
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({ summary: '更新食材' })
  update(
    @Param('ingredientId') ingredientId: string,
    @Body() dto: UpdateIngredientDto,
    @Session() session: UserSession,
  ): Promise<IngredientResponseDto> {
    return this.ingredientsService.update(ingredientId, dto, session.user.id);
  }

  @Delete()
  @Roles({ inventory: ['delete'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({ summary: '刪除食材' })
  remove(@Param('ingredientId') ingredientId: string): Promise<void> {
    return this.ingredientsService.remove(ingredientId);
  }

  @Get('price-history')
  @Roles({ purchasing: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '查詢食材報價歷史' })
  @ApiOkResponse({ type: IngredientPriceHistoryListResponseDto })
  findPriceHistory(
    @Param('ingredientId') ingredientId: string,
    @Query() query: IngredientPriceHistoryQueryDto,
  ): Promise<IngredientPriceHistoryListResponseDto> {
    return this.ingredientPriceHistoryService.findAll(ingredientId, query);
  }

  @Get('price-history/:historyId/impact')
  @Roles({ operatingCost: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '試算報價變動對配方成本與成本率的影響' })
  @ApiOkResponse({ type: IngredientPriceImpactResponseDto })
  findPriceImpact(
    @Param('ingredientId') ingredientId: string,
    @Param('historyId') historyId: string,
  ): Promise<IngredientPriceImpactResponseDto> {
    return this.ingredientPriceHistoryService.impact(ingredientId, historyId);
  }

  @Get('inventory-transactions')
  @Roles({ inventoryTransaction: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '查詢食材庫存異動' })
  @ApiOkResponse({ type: InventoryTransactionListResponseDto })
  findAllTransactions(
    @Param('ingredientId') ingredientId: string,
    @Query() query: InventoryTransactionPaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryTransactionListResponseDto> {
    return this.inventoryTransactionsService.findAll(
      ingredientId,
      query,
      canReadPurchasing,
    );
  }

  @Get('inventory-transactions/export.csv')
  @Roles({ inventoryTransaction: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '匯出食材庫存異動 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportTransactions(
    @Param('ingredientId') ingredientId: string,
    @Query() query: InventoryTransactionExportQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<StreamableFile> {
    const csv = await this.inventoryTransactionCsvService.transactions(
      ingredientId,
      query,
      canReadPurchasing,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="inventory-transactions.csv"',
    });
  }

  @Post('inventory-transactions')
  @Roles({ inventoryTransaction: ['create'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({ summary: '登記食材庫存異動' })
  createTransaction(
    @Param('ingredientId') ingredientId: string,
    @Body() dto: CreateInventoryTransactionDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransactionResponseDto> {
    return this.inventoryTransactionsService.create(ingredientId, dto, {
      canReadPurchasing,
      createdBy: session.user.id,
    });
  }

  @Post('waste')
  @Roles({ inventoryTransaction: ['create'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiHeader({
    description: '同一次報廢重試請帶同一把鍵，重送會回傳第一次的結果',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '登記食材報廢' })
  createWaste(
    @Param('ingredientId') ingredientId: string,
    @Body() dto: CreateIngredientWasteDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransactionWithShortfallsResponseDto> {
    return this.inventoryTransactionsService.waste(
      ingredientId,
      dto,
      canReadPurchasing,
      session.user.id,
      idempotencyKey,
    );
  }

  @Get('lots')
  @Roles({ inventory: ['read'] }, 'ingredientId')
  @ApiOperation({ summary: '列出尚有剩餘的批次（依先到期先出的扣用順序）' })
  @ApiOkResponse({ type: [IngredientLotResponseDto] })
  findLots(
    @Param('ingredientId') ingredientId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<IngredientLotResponseDto[]> {
    return this.inventoryTransactionsService.findLots(
      ingredientId,
      canReadPurchasing,
    );
  }

  @Get('menu-items')
  @Roles({ inventory: ['read'] }, 'ingredientId')
  @ApiOperation({
    summary: '列出用到這個食材的品項與客製選項，含經由自製食材用到的',
  })
  @ApiOkResponse({ type: [IngredientMenuItemDto] })
  findMenuItems(
    @Param('ingredientId') ingredientId: string,
  ): Promise<IngredientMenuItemDto[]> {
    return this.inventoryTransactionsService.findMenuItems(ingredientId);
  }

  @Post('lots/:lotId/hold')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles({ inventoryTransaction: ['create'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({
    summary: '停用一批食材',
    description:
      '同一次入庫（含已開封的部分）與相同供應商批號的批次一起停用；停用的量不計入可用庫存，扣料、開封與到期報廢都跳過',
  })
  holdLot(
    @Param('ingredientId') ingredientId: string,
    @Param('lotId') lotId: string,
    @Body() dto: HoldLotDto,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.inventoryTransactionsService.holdLot(
      ingredientId,
      lotId,
      dto,
      session.user.id,
    );
  }

  @Post('lots/:lotId/release')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles({ inventory: ['update'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({
    summary: '解除停用一批食材',
    description: '與停用時相同，同一批一起解除',
  })
  releaseLot(
    @Param('ingredientId') ingredientId: string,
    @Param('lotId') lotId: string,
    @Body() { note }: ResolveHeldLotDto,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.inventoryTransactionsService.releaseLot(
      ingredientId,
      lotId,
      note,
      session.user.id,
    );
  }

  @Post('lots/:lotId/discard')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles({ inventory: ['update'] }, 'ingredientId')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiOperation({
    summary: '把停用的一批食材登記成報廢',
    description: '報廢原因為 unsafe；與停用時相同，同一批一起報廢',
  })
  discardLot(
    @Param('ingredientId') ingredientId: string,
    @Param('lotId') lotId: string,
    @Body() { note }: ResolveHeldLotDto,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.inventoryTransactionsService.discardLot(
      ingredientId,
      lotId,
      note,
      session.user.id,
    );
  }

  @Post('open')
  @Roles({ inventoryTransaction: ['create'] }, 'ingredientId')
  @ApiOperation({ summary: '開封一個包裝' })
  openPackage(
    @Param('ingredientId') ingredientId: string,
    @Session() session: UserSession,
  ): Promise<OpenedLotResponseDto> {
    return this.inventoryTransactionsService.openPackage(
      ingredientId,
      session.user.id,
    );
  }
}
