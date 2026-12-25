import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { withImageUrl } from '../images/image-url.js';
import { ReorderDto } from '../menus/dto/reorder.dto.js';

import {
  CATALOG_ITEM_AUDIT,
  CATALOG_ITEM_COMBO_GROUP_AUDIT,
  CATALOG_MODIFIER_AUDIT,
  CREATED_CATALOG_ITEM_AUDIT,
  CREATED_CATALOG_ITEM_COMBO_GROUP_AUDIT,
  CREATED_CATALOG_MODIFIER_AUDIT,
} from './catalog-audit.js';
import { CatalogMenuEventsService } from './catalog-menu-events.service.js';
import { CatalogService } from './catalog.service.js';
import {
  CatalogItemComboGroupListResponseDto,
  CatalogItemComboGroupResponseDto,
} from './dto/catalog-item-combo-group-response.dto.js';
import {
  CatalogItemListResponseDto,
  CatalogItemReferenceListResponseDto,
  CatalogItemResponseDto,
} from './dto/catalog-item-response.dto.js';
import {
  CatalogModifierGroupListResponseDto,
  CatalogModifierGroupResponseDto,
} from './dto/catalog-modifier-group-response.dto.js';
import {
  CatalogModifierListResponseDto,
  CatalogModifierResponseDto,
} from './dto/catalog-modifier-response.dto.js';
import {
  CatalogSectionListResponseDto,
  CatalogSectionResponseDto,
} from './dto/catalog-section-response.dto.js';
import { CreateCatalogItemDto } from './dto/create-catalog-item.dto.js';
import { CreateCatalogItemComboGroupDto } from './dto/create-catalog-item-combo-group.dto.js';
import { CreateCatalogModifierGroupDto } from './dto/create-catalog-modifier-group.dto.js';
import { CreateCatalogModifierDto } from './dto/create-catalog-modifier.dto.js';
import { CreateCatalogSectionDto } from './dto/create-catalog-section.dto.js';
import { UpdateCatalogItemComboGroupDto } from './dto/update-catalog-item-combo-group.dto.js';
import { UpdateCatalogItemDto } from './dto/update-catalog-item.dto.js';
import { UpdateCatalogModifierGroupDto } from './dto/update-catalog-modifier-group.dto.js';
import { UpdateCatalogModifierDto } from './dto/update-catalog-modifier.dto.js';
import { CatalogItemListingListResponseDto } from './dto/store-catalog-item-response.dto.js';
import { UpdateCatalogSectionDto } from './dto/update-catalog-section.dto.js';
import { StoreCatalogService } from './store-catalog.service.js';

@ApiTags('catalog')
@UseGuards(AdminGuard)
@Controller('catalog')
export class AdminCatalogController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly catalogMenuEvents: CatalogMenuEventsService,
    private readonly storeCatalogService: StoreCatalogService,
  ) {}

  @Post('sections')
  @Audit('catalogSection', { response: true })
  @ApiOperation({ summary: '建立品牌目錄分類' })
  async createSection(
    @Body() dto: CreateCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    return withImageUrl(await this.catalogService.createSection(dto));
  }

  @Get('sections')
  @ApiOperation({ summary: '取得所有目錄分類' })
  @ApiOkResponse({ type: CatalogSectionListResponseDto })
  async findAllSections(): Promise<CatalogSectionListResponseDto> {
    const data = await this.catalogService.sections();

    return {
      data: data.map((row) => withImageUrl(row)),
      total: data.length,
    };
  }

  @Patch('sections/reorder')
  @Audit('catalogSection', { body: 'ids' })
  @ApiOperation({ summary: '重新排序目錄分類' })
  async reorderSections(@Body() { ids }: ReorderDto): Promise<void> {
    await this.catalogService.reorderSections(ids);
    await this.catalogMenuEvents.push({ sectionIds: ids });
  }

  @Get('sections/:catalogSectionId')
  @ApiOperation({ summary: '取得目錄分類詳情' })
  async findSection(
    @Param('catalogSectionId') catalogSectionId: string,
  ): Promise<CatalogSectionResponseDto> {
    return withImageUrl(await this.catalogService.section(catalogSectionId));
  }

  @Patch('sections/:catalogSectionId')
  @Audit('catalogSection', { param: 'catalogSectionId' })
  @ApiOperation({ summary: '更新目錄分類' })
  async updateSection(
    @Param('catalogSectionId') catalogSectionId: string,
    @Body() dto: UpdateCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    const row = await this.catalogService.updateSection(catalogSectionId, dto);
    await this.catalogMenuEvents.push({ sectionIds: [catalogSectionId] });

    return withImageUrl(row);
  }

  @Post('sections/:catalogSectionId/promote')
  @HttpCode(200)
  @Audit('catalogSection', { param: 'catalogSectionId' })
  @ApiOperation({ summary: '把門市獨家分類升級為品牌分類' })
  async promoteSection(
    @Param('catalogSectionId') catalogSectionId: string,
  ): Promise<CatalogSectionResponseDto> {
    const row = await this.catalogService.promoteSection(catalogSectionId);
    await this.catalogMenuEvents.push({ sectionIds: [catalogSectionId] });

    return withImageUrl(row);
  }

  @Delete('sections/:catalogSectionId')
  @Audit('catalogSection', { param: 'catalogSectionId' })
  @ApiOperation({ summary: '刪除目錄分類' })
  async deleteSection(
    @Param('catalogSectionId') catalogSectionId: string,
  ): Promise<CatalogSectionResponseDto> {
    return withImageUrl(
      await this.catalogService.deleteSection(catalogSectionId),
    );
  }

  @Post('sections/:catalogSectionId/items')
  @Audit(...CREATED_CATALOG_ITEM_AUDIT)
  @ApiOperation({ summary: '在品牌目錄分類建立品項' })
  async createItem(
    @Param('catalogSectionId') catalogSectionId: string,
    @Body() dto: CreateCatalogItemDto,
  ): Promise<CatalogItemResponseDto> {
    return withImageUrl(
      await this.catalogService.createItem(catalogSectionId, dto),
    );
  }

  @Get('sections/:catalogSectionId/items')
  @ApiOperation({ summary: '取得目錄分類的所有品項' })
  @ApiOkResponse({ type: CatalogItemListResponseDto })
  async findAllItems(
    @Param('catalogSectionId') catalogSectionId: string,
  ): Promise<CatalogItemListResponseDto> {
    const data = await this.catalogService.items(catalogSectionId);

    return {
      data: data.map((row) => withImageUrl(row)),
      total: data.length,
    };
  }

  @Patch('sections/:catalogSectionId/items/reorder')
  @Audit('catalogItem', { body: 'ids' })
  @ApiOperation({ summary: '重新排序目錄分類內的品項' })
  async reorderItems(
    @Param('catalogSectionId') catalogSectionId: string,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    await this.catalogService.reorderItems(catalogSectionId, ids);
    await this.catalogMenuEvents.push({ itemIds: ids });
  }

  @Get('items')
  @ApiOperation({ summary: '取得所有分類的目錄品項' })
  @ApiOkResponse({ type: CatalogItemListResponseDto })
  async findEveryItem(): Promise<CatalogItemListResponseDto> {
    const data = await this.catalogService.allItems();

    return {
      data: data.map((row) => withImageUrl(row)),
      total: data.length,
    };
  }

  @Get('items/:catalogItemId')
  @ApiOperation({ summary: '取得目錄品項詳情' })
  async findItem(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemResponseDto> {
    return withImageUrl(await this.catalogService.item(catalogItemId));
  }

  @Get('items/:catalogItemId/listings')
  @ApiOperation({ summary: '取得目錄品項在各門市的上架列' })
  @ApiOkResponse({ type: CatalogItemListingListResponseDto })
  async findItemListings(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemListingListResponseDto> {
    const data = await this.storeCatalogService.listings(catalogItemId);

    return { data, total: data.length };
  }

  @Get('items/:catalogItemId/combos')
  @ApiOperation({ summary: '取得把這個目錄品項列為選項的套餐' })
  @ApiOkResponse({ type: CatalogItemReferenceListResponseDto })
  async findItemCombos(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemReferenceListResponseDto> {
    const data = await this.catalogService.combosOffering(catalogItemId);

    return { data, total: data.length };
  }

  @Patch('items/:catalogItemId')
  @Audit(...CATALOG_ITEM_AUDIT)
  @ApiOperation({ summary: '更新目錄品項' })
  async updateItem(
    @Param('catalogItemId') catalogItemId: string,
    @Body() dto: UpdateCatalogItemDto,
  ): Promise<CatalogItemResponseDto> {
    const row = await this.catalogService.updateItem(catalogItemId, dto);
    await this.catalogMenuEvents.push({ itemIds: [catalogItemId] });

    return withImageUrl(row);
  }

  @Post('items/:catalogItemId/promote')
  @HttpCode(200)
  @Audit('catalogItem', { param: 'catalogItemId' })
  @ApiOperation({ summary: '把門市獨家品項升級為品牌品項' })
  async promoteItem(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemResponseDto> {
    return withImageUrl(await this.catalogService.promoteItem(catalogItemId));
  }

  @Delete('items/:catalogItemId')
  @Audit('catalogItem', { param: 'catalogItemId' })
  @ApiOperation({ summary: '刪除目錄品項' })
  async deleteItem(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemResponseDto> {
    return withImageUrl(await this.catalogService.deleteItem(catalogItemId));
  }

  @Post('items/:catalogItemId/combo-groups')
  @Audit(...CREATED_CATALOG_ITEM_COMBO_GROUP_AUDIT)
  @ApiOperation({ summary: '在目錄品項建立套餐群組' })
  async createComboGroup(
    @Param('catalogItemId') catalogItemId: string,
    @Body() dto: CreateCatalogItemComboGroupDto,
  ): Promise<CatalogItemComboGroupResponseDto> {
    const row = await this.catalogService.createComboGroup(catalogItemId, dto);
    await this.catalogMenuEvents.push({ itemIds: [catalogItemId] });

    return row;
  }

  @Get('items/:catalogItemId/combo-groups')
  @ApiOperation({ summary: '取得目錄品項的所有套餐群組' })
  @ApiOkResponse({ type: CatalogItemComboGroupListResponseDto })
  async findAllComboGroups(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemComboGroupListResponseDto> {
    const data = await this.catalogService.comboGroups(catalogItemId);

    return { data, total: data.length };
  }

  @Patch('items/:catalogItemId/combo-groups/reorder')
  @Audit('catalogItemComboGroup', { body: 'ids' })
  @ApiOperation({ summary: '重新排序目錄品項的套餐群組' })
  async reorderComboGroups(
    @Param('catalogItemId') catalogItemId: string,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    await this.catalogService.reorderComboGroups(catalogItemId, ids);
    await this.catalogMenuEvents.push({ itemIds: [catalogItemId] });
  }

  @Patch('combo-groups/:catalogItemComboGroupId')
  @Audit(...CATALOG_ITEM_COMBO_GROUP_AUDIT)
  @ApiOperation({ summary: '更新套餐群組' })
  async updateComboGroup(
    @Param('catalogItemComboGroupId') catalogItemComboGroupId: string,
    @Body() dto: UpdateCatalogItemComboGroupDto,
  ): Promise<CatalogItemComboGroupResponseDto> {
    const row = await this.catalogService.updateComboGroup(
      catalogItemComboGroupId,
      dto,
    );
    await this.catalogMenuEvents.push({ itemIds: [row.catalogItemId] });

    return row;
  }

  @Delete('combo-groups/:catalogItemComboGroupId')
  @Audit('catalogItemComboGroup', { param: 'catalogItemComboGroupId' })
  @ApiOperation({ summary: '刪除套餐群組' })
  async deleteComboGroup(
    @Param('catalogItemComboGroupId') catalogItemComboGroupId: string,
  ): Promise<CatalogItemComboGroupResponseDto> {
    const row = await this.catalogService.deleteComboGroup(
      catalogItemComboGroupId,
    );
    await this.catalogMenuEvents.push({ itemIds: [row.catalogItemId] });

    return row;
  }

  @Post('modifier-groups')
  @Audit('catalogModifierGroup', { response: true })
  @ApiOperation({ summary: '建立品牌目錄選項群組' })
  createModifierGroup(
    @Body() dto: CreateCatalogModifierGroupDto,
  ): Promise<CatalogModifierGroupResponseDto> {
    return this.catalogService.createModifierGroup(dto);
  }

  @Get('modifier-groups')
  @ApiOperation({ summary: '取得所有目錄選項群組' })
  @ApiOkResponse({ type: CatalogModifierGroupListResponseDto })
  async findAllModifierGroups(): Promise<CatalogModifierGroupListResponseDto> {
    const data = await this.catalogService.modifierGroups();

    return { data, total: data.length };
  }

  @Patch('modifier-groups/reorder')
  @Audit('catalogModifierGroup', { body: 'ids' })
  @ApiOperation({ summary: '重新排序目錄選項群組' })
  reorderModifierGroups(@Body() { ids }: ReorderDto): Promise<void> {
    return this.catalogService.reorderModifierGroups(ids);
  }

  @Get('modifier-groups/:catalogModifierGroupId')
  @ApiOperation({ summary: '取得目錄選項群組詳情' })
  findModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
  ): Promise<CatalogModifierGroupResponseDto> {
    return this.catalogService.modifierGroup(catalogModifierGroupId);
  }

  @Patch('modifier-groups/:catalogModifierGroupId')
  @Audit('catalogModifierGroup', { param: 'catalogModifierGroupId' })
  @ApiOperation({ summary: '更新目錄選項群組' })
  async updateModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @Body() dto: UpdateCatalogModifierGroupDto,
  ): Promise<CatalogModifierGroupResponseDto> {
    const row = await this.catalogService.updateModifierGroup(
      catalogModifierGroupId,
      dto,
    );
    await this.catalogMenuEvents.push({
      modifierGroupIds: [catalogModifierGroupId],
    });

    return row;
  }

  @Post('modifier-groups/:catalogModifierGroupId/promote')
  @HttpCode(200)
  @Audit('catalogModifierGroup', { param: 'catalogModifierGroupId' })
  @ApiOperation({ summary: '把門市獨家選項群組與其選項升級為品牌群組' })
  promoteModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
  ): Promise<CatalogModifierGroupResponseDto> {
    return this.catalogService.promoteModifierGroup(catalogModifierGroupId);
  }

  @Delete('modifier-groups/:catalogModifierGroupId')
  @Audit('catalogModifierGroup', { param: 'catalogModifierGroupId' })
  @ApiOperation({ summary: '刪除目錄選項群組與其選項' })
  deleteModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
  ): Promise<CatalogModifierGroupResponseDto> {
    return this.catalogService.deleteModifierGroup(catalogModifierGroupId);
  }

  @Post('modifier-groups/:catalogModifierGroupId/modifiers')
  @Audit(...CREATED_CATALOG_MODIFIER_AUDIT)
  @ApiOperation({ summary: '在目錄選項群組建立選項' })
  async createModifier(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @Body() dto: CreateCatalogModifierDto,
  ): Promise<CatalogModifierResponseDto> {
    const row = await this.catalogService.createModifier(
      catalogModifierGroupId,
      dto,
    );
    await this.catalogMenuEvents.push({
      modifierGroupIds: [catalogModifierGroupId],
    });

    return withImageUrl(row);
  }

  @Get('modifier-groups/:catalogModifierGroupId/modifiers')
  @ApiOperation({ summary: '取得目錄選項群組的所有選項' })
  @ApiOkResponse({ type: CatalogModifierListResponseDto })
  async findAllModifiers(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
  ): Promise<CatalogModifierListResponseDto> {
    const data = await this.catalogService.modifiers(catalogModifierGroupId);

    return {
      data: data.map((row) => withImageUrl(row)),
      total: data.length,
    };
  }

  @Patch('modifier-groups/:catalogModifierGroupId/modifiers/reorder')
  @Audit('catalogModifier', { body: 'ids' })
  @ApiOperation({ summary: '重新排序目錄選項群組內的選項' })
  async reorderModifiers(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    await this.catalogService.reorderModifiers(catalogModifierGroupId, ids);
    await this.catalogMenuEvents.push({
      modifierGroupIds: [catalogModifierGroupId],
    });
  }

  @Get('modifiers')
  @ApiOperation({ summary: '取得所有群組的目錄選項' })
  @ApiOkResponse({ type: CatalogModifierListResponseDto })
  async findEveryModifier(): Promise<CatalogModifierListResponseDto> {
    const data = await this.catalogService.allModifiers();

    return {
      data: data.map((row) => withImageUrl(row)),
      total: data.length,
    };
  }

  @Get('modifiers/:catalogModifierId')
  @ApiOperation({ summary: '取得目錄選項詳情' })
  async findModifier(
    @Param('catalogModifierId') catalogModifierId: string,
  ): Promise<CatalogModifierResponseDto> {
    return withImageUrl(await this.catalogService.modifier(catalogModifierId));
  }

  @Patch('modifiers/:catalogModifierId')
  @Audit(...CATALOG_MODIFIER_AUDIT)
  @ApiOperation({ summary: '更新目錄選項' })
  async updateModifier(
    @Param('catalogModifierId') catalogModifierId: string,
    @Body() dto: UpdateCatalogModifierDto,
  ): Promise<CatalogModifierResponseDto> {
    const row = await this.catalogService.updateModifier(
      catalogModifierId,
      dto,
    );
    await this.catalogMenuEvents.push({
      modifierGroupIds: [row.catalogModifierGroupId],
    });

    return withImageUrl(row);
  }

  @Delete('modifiers/:catalogModifierId')
  @Audit('catalogModifier', { param: 'catalogModifierId' })
  @ApiOperation({ summary: '刪除目錄選項' })
  async deleteModifier(
    @Param('catalogModifierId') catalogModifierId: string,
  ): Promise<CatalogModifierResponseDto> {
    const row = await this.catalogService.deleteModifier(catalogModifierId);
    await this.catalogMenuEvents.push({
      modifierGroupIds: [row.catalogModifierGroupId],
    });

    return withImageUrl(row);
  }
}
