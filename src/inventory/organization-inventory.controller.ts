import {
  Body,
  Controller,
  Delete,
  Get,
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
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import { I18nLang } from 'nestjs-i18n';

import { Audit } from '../common/decorators/audit.decorator.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { IdsDto } from '../common/dto/ids.dto.js';
import { toLanguage } from '../common/utils/language.js';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import { MenuEventsInterceptor } from '../menus/interceptors/menu-events.interceptor.js';
import { ReorderDto } from '../menus/dto/reorder.dto.js';
import {
  ApiQrCardPdf,
  qrCardPdfFile,
} from '../orders/qr-card-pdf.decorator.js';

import { BatchSuggestionDto } from './dto/batch-suggestion-response.dto.js';
import { BusinessDayResponseDto } from './dto/business-day-response.dto.js';
import { CreateIngredientBatchDto } from './dto/create-ingredient-batch.dto.js';
import { CreateIngredientDto } from './dto/create-ingredient.dto.js';
import { CreateInventoryReceiptDto } from './dto/create-inventory-receipt.dto.js';
import { CreateProductWasteDto } from './dto/create-product-waste.dto.js';
import { CreateRecipeDto } from './dto/create-recipe.dto.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { IngredientPaginationQueryDto } from './dto/ingredient-pagination-query.dto.js';
import {
  IngredientListResponseDto,
  IngredientResponseDto,
} from './dto/ingredient-response.dto.js';
import {
  InventoryReceiptPaginationQueryDto,
  InventoryReceiptSuggestionQueryDto,
} from './dto/inventory-receipt-pagination-query.dto.js';
import {
  InventoryReceiptListResponseDto,
  InventoryReceiptResponseDto,
  InventoryReceiptSuggestionDto,
} from './dto/inventory-receipt-response.dto.js';
import { InventoryTransactionWithShortfallsResponseDto } from './dto/inventory-transaction-response.dto.js';
import { RecipePaginationQueryDto } from './dto/recipe-pagination-query.dto.js';
import {
  MenuItemRecipeDetailResponseDto,
  RecipeListResponseDto,
  RecipeResponseDto,
} from './dto/recipe-response.dto.js';
import { SupplierPaginationQueryDto } from './dto/supplier-pagination-query.dto.js';
import {
  SupplierListResponseDto,
  SupplierResponseDto,
} from './dto/supplier-response.dto.js';
import { IngredientsService } from './ingredients.service.js';
import { InventoryTransactionsService } from './inventory-transactions.service.js';
import { MenuStockInterceptor } from './menu-stock.interceptor.js';
import { recipeBookPdfName } from './recipe-pdf.service.js';
import { RecipesService } from './recipes.service.js';
import { SuppliersService } from './suppliers.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@UseInterceptors(MenuStockInterceptor)
@Controller('organizations/:organizationSlug')
export class OrganizationInventoryController {
  constructor(
    private readonly ingredientsService: IngredientsService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly recipesService: RecipesService,
    private readonly suppliersService: SuppliersService,
  ) {}

  @Get('ingredients')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢食材列表' })
  @ApiOkResponse({ type: IngredientListResponseDto })
  findAllIngredients(
    @OrganizationId() organizationId: string,
    @Query() query: IngredientPaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<IngredientListResponseDto> {
    return this.ingredientsService.findAll(
      organizationId,
      query,
      canReadPurchasing,
    );
  }

  @Post('ingredients')
  @Roles({ inventory: ['create'] }, 'organizationSlug')
  @Audit('ingredient', { response: true })
  @ApiOperation({ summary: '建立食材' })
  createIngredient(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateIngredientDto,
    @Session() session: UserSession,
  ): Promise<IngredientResponseDto> {
    return this.ingredientsService.create(organizationId, dto, session.user.id);
  }

  @Post('ingredients/:ingredientId/batches')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @Audit('ingredient', { param: 'ingredientId' })
  @ApiHeader({
    description: '同一次製作重試請帶同一把鍵，重送會回傳第一次的結果',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '依來源食譜製作一批食材' })
  createIngredientBatch(
    @OrganizationId() organizationId: string,
    @Param('ingredientId') ingredientId: string,
    @Body() dto: CreateIngredientBatchDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransactionWithShortfallsResponseDto> {
    return this.inventoryTransactionsService.produceBatch(
      organizationId,
      ingredientId,
      dto,
      canReadPurchasing,
      session.user.id,
      idempotencyKey,
    );
  }

  @Post('inventory/waste')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiHeader({
    description: '同一次報廢重試請帶同一把鍵，重送會回傳第一次的結果',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '依食譜登記成品報廢' })
  createProductWaste(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateProductWasteDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryTransactionWithShortfallsResponseDto[]> {
    return this.inventoryTransactionsService.wasteProduct(
      organizationId,
      dto,
      canReadPurchasing,
      session.user.id,
      idempotencyKey,
    );
  }

  @Post('inventory/receipts')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @Audit(
    {
      resource: 'ingredient',
      idSource: { body: 'items', key: 'ingredientId' },
    },
    { resource: 'purchaseOrder', idSource: { body: 'purchaseOrderId' } },
  )
  @ApiHeader({
    description: '同一張進貨單重試請帶同一把鍵，重送會回傳既有進貨單',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '點收一張進貨單' })
  createInventoryReceipt(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateInventoryReceiptDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @HasPermission({ purchasing: ['update'] }) canUpdatePurchasing: boolean,
    @HasPermission({ inventory: ['update'] }) canUpdateInventory: boolean,
    @Session() session: UserSession,
  ): Promise<InventoryReceiptResponseDto> {
    return this.inventoryTransactionsService.receive(
      organizationId,
      dto,
      idempotencyKey,
      canReadPurchasing,
      session.user.id,
      canUpdatePurchasing,
      canUpdateInventory,
    );
  }

  @Get('inventory/receipts')
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢進貨單列表' })
  @ApiOkResponse({ type: InventoryReceiptListResponseDto })
  findAllInventoryReceipts(
    @OrganizationId() organizationId: string,
    @Query() query: InventoryReceiptPaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryReceiptListResponseDto> {
    return this.inventoryTransactionsService.findAllReceipts(
      organizationId,
      query,
      canReadPurchasing,
    );
  }

  @Get('inventory/receipts/suggestions')
  @Roles(
    { inventoryTransaction: ['create'], purchasing: ['read'] },
    'organizationSlug',
  )
  @ApiOperation({
    summary: '列出供應商底下低於安全庫存的食材，給點收表單預帶',
  })
  @ApiOkResponse({ type: [InventoryReceiptSuggestionDto] })
  findInventoryReceiptSuggestions(
    @OrganizationId() organizationId: string,
    @Query() { supplierId }: InventoryReceiptSuggestionQueryDto,
  ): Promise<InventoryReceiptSuggestionDto[]> {
    return this.inventoryTransactionsService.findReceiptSuggestions(
      organizationId,
      supplierId,
    );
  }

  @Get('inventory/batch-suggestions')
  @Roles({ inventoryTransaction: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '依過去 8 週同星期幾的訂單用量，建議今天各自製半成品要做幾批',
  })
  @ApiOkResponse({ type: [BatchSuggestionDto] })
  findBatchSuggestions(
    @OrganizationId() organizationId: string,
  ): Promise<BatchSuggestionDto[]> {
    return this.inventoryTransactionsService.findBatchSuggestions(
      organizationId,
    );
  }

  @Get('business-day')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '查詢門市目前的營業日與換日點的依據' })
  @ApiOkResponse({ type: BusinessDayResponseDto })
  findBusinessDay(
    @OrganizationId() organizationId: string,
  ): Promise<BusinessDayResponseDto> {
    return this.inventoryTransactionsService.findBusinessDay(organizationId);
  }

  @Get('inventory/receipts/:receiptId')
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢一張進貨單' })
  @ApiOkResponse({ type: InventoryReceiptResponseDto })
  findInventoryReceipt(
    @OrganizationId() organizationId: string,
    @Param('receiptId') receiptId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryReceiptResponseDto> {
    return this.inventoryTransactionsService.findReceipt(
      organizationId,
      receiptId,
      canReadPurchasing,
    );
  }

  @Patch('ingredients/reorder')
  @Roles({ inventory: ['update'] }, 'organizationSlug')
  @Audit('ingredient', { body: 'ids' })
  @ApiOperation({ summary: '重新排序食材' })
  reorderIngredients(
    @OrganizationId() organizationId: string,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    return this.ingredientsService.reorder(organizationId, ids);
  }

  @Delete('ingredients')
  @Roles({ inventory: ['delete'] }, 'organizationSlug')
  @Audit('ingredient', { body: 'ids' })
  @ApiOperation({ summary: '批次刪除食材' })
  removeIngredients(
    @OrganizationId() organizationId: string,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.ingredientsService.removeMany(organizationId, ids);
  }

  @Get('suppliers')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢供應商列表' })
  @ApiOkResponse({ type: SupplierListResponseDto })
  findAllSuppliers(
    @OrganizationId() organizationId: string,
    @Query() query: SupplierPaginationQueryDto,
  ): Promise<SupplierListResponseDto> {
    return this.suppliersService.findAll(organizationId, query);
  }

  @Delete('suppliers')
  @Roles({ purchasing: ['delete'] }, 'organizationSlug')
  @Audit('supplier', { body: 'ids' })
  @ApiOperation({ summary: '批次刪除供應商' })
  removeSuppliers(
    @OrganizationId() organizationId: string,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.suppliersService.removeMany(organizationId, ids);
  }

  @Post('suppliers')
  @Roles({ purchasing: ['create'] }, 'organizationSlug')
  @Audit(
    { resource: 'supplier', idSource: { response: true } },
    {
      resource: 'ingredient',
      idSource: [
        { body: 'ingredientIds' },
        { column: 'supplierId', response: true },
      ],
    },
  )
  @ApiOperation({ summary: '建立供應商' })
  createSupplier(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateSupplierDto,
    @Session() session: UserSession,
  ): Promise<SupplierResponseDto> {
    return this.suppliersService.create(organizationId, dto, session.user.id);
  }

  @Get('recipes')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢食譜列表' })
  @ApiOkResponse({ type: RecipeListResponseDto })
  findAllRecipes(
    @OrganizationId() organizationId: string,
    @Query() query: RecipePaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<RecipeListResponseDto> {
    return this.recipesService.findAll(
      organizationId,
      query,
      canReadPurchasing,
    );
  }

  @Get('recipes/pdf')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '下載整本食譜 PDF（A4），依菜單品項、客製選項、自製半成品分節，每份食譜換頁',
  })
  @ApiQrCardPdf()
  async findAllRecipesPdf(
    @OrganizationId() organizationId: string,
    @Param('organizationSlug') organizationSlug: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.recipesService.bookPdf(
        organizationId,
        canReadPurchasing,
        toLanguage(lang),
      ),
      recipeBookPdfName(organizationSlug),
    );
  }

  @Get('catalog-modifiers/:catalogModifierId/recipe')
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '取得目錄選項在本店的食譜' })
  async findCatalogModifierRecipe(
    @OrganizationId() organizationId: string,
    @Param('catalogModifierId') catalogModifierId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<MenuItemRecipeDetailResponseDto> {
    return {
      recipe: await this.recipesService.findOneByCatalogModifier(
        organizationId,
        catalogModifierId,
        canReadPurchasing,
      ),
    };
  }

  @Post('recipes')
  @Roles({ inventory: ['create'] }, 'organizationSlug')
  @UseInterceptors(MenuEventsInterceptor)
  @Audit('recipe', { response: true })
  @ApiOperation({ summary: '建立食譜' })
  createRecipe(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateRecipeDto,
  ): Promise<RecipeResponseDto> {
    return this.recipesService.create(organizationId, dto);
  }
}
