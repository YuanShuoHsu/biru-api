import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { withImageUrl } from '../images/image-url.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { ReorderDto } from '../menus/dto/reorder.dto.js';
import { MenuEventsInterceptor } from '../menus/interceptors/menu-events.interceptor.js';

import {
  CATALOG_ITEM_AUDIT,
  CATALOG_ITEM_COMBO_GROUP_AUDIT,
  CATALOG_MODIFIER_AUDIT,
  CREATED_CATALOG_ITEM_AUDIT,
  CREATED_CATALOG_ITEM_COMBO_GROUP_AUDIT,
  CREATED_CATALOG_MODIFIER_AUDIT,
} from './catalog-audit.js';
import { CatalogService } from './catalog.service.js';
import {
  CatalogItemComboGroupListResponseDto,
  CatalogItemComboGroupResponseDto,
} from './dto/catalog-item-combo-group-response.dto.js';
import { CatalogItemResponseDto } from './dto/catalog-item-response.dto.js';
import { CatalogModifierGroupResponseDto } from './dto/catalog-modifier-group-response.dto.js';
import { CatalogModifierResponseDto } from './dto/catalog-modifier-response.dto.js';
import { CatalogSectionResponseDto } from './dto/catalog-section-response.dto.js';
import { CreateStoreCatalogItemDto } from './dto/create-catalog-item.dto.js';
import { CreateCatalogItemComboGroupDto } from './dto/create-catalog-item-combo-group.dto.js';
import { CreateCatalogModifierGroupDto } from './dto/create-catalog-modifier-group.dto.js';
import { CreateCatalogModifierDto } from './dto/create-catalog-modifier.dto.js';
import { CreateStoreCatalogSectionDto } from './dto/create-catalog-section.dto.js';
import { UpdateCatalogItemComboGroupDto } from './dto/update-catalog-item-combo-group.dto.js';
import { UpdateCatalogItemDto } from './dto/update-catalog-item.dto.js';
import { UpdateCatalogModifierGroupDto } from './dto/update-catalog-modifier-group.dto.js';
import { UpdateCatalogModifierDto } from './dto/update-catalog-modifier.dto.js';
import { UpdateStoreCatalogSectionDto } from './dto/update-catalog-section.dto.js';

@ApiTags('catalog')
@Controller()
@UseInterceptors(MenuEventsInterceptor)
export class StoreExclusiveCatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post('organizations/:organizationSlug/catalog/sections')
  @Roles({ menu: ['create'] }, 'organizationSlug')
  @Audit('catalogSection', { response: true })
  @ApiParam({ name: 'organizationSlug', type: String })
  @ApiOperation({ summary: '建立本店獨家目錄分類' })
  async createSection(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateStoreCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.createSection(dto, organizationId),
    );
  }

  @Patch('catalog-sections/:catalogSectionId')
  @Roles({ menu: ['update'] }, 'catalogSectionId')
  @Audit('catalogSection', { param: 'catalogSectionId' })
  @ApiOperation({ summary: '更新本店獨家目錄分類' })
  async updateSection(
    @Param('catalogSectionId') catalogSectionId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateStoreCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.updateSection(
        catalogSectionId,
        dto,
        organizationId,
      ),
    );
  }

  @Delete('catalog-sections/:catalogSectionId')
  @Roles({ menu: ['delete'] }, 'catalogSectionId')
  @Audit('catalogSection', { param: 'catalogSectionId' })
  @ApiOperation({ summary: '刪除本店獨家目錄分類' })
  async deleteSection(
    @Param('catalogSectionId') catalogSectionId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<CatalogSectionResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.deleteSection(catalogSectionId, organizationId),
    );
  }

  @Post('organizations/:organizationSlug/catalog/items')
  @Roles({ menu: ['create'] }, 'organizationSlug')
  @Audit(...CREATED_CATALOG_ITEM_AUDIT)
  @ApiParam({ name: 'organizationSlug', type: String })
  @ApiOperation({ summary: '建立本店獨家目錄品項' })
  async createItem(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() { catalogSectionId, ...dto }: CreateStoreCatalogItemDto,
  ): Promise<CatalogItemResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.createItem(
        catalogSectionId,
        dto,
        organizationId,
      ),
    );
  }

  @Patch('catalog-items/:catalogItemId')
  @Roles({ menu: ['update'] }, 'catalogItemId')
  @Audit(...CATALOG_ITEM_AUDIT)
  @ApiOperation({ summary: '更新本店獨家目錄品項' })
  async updateItem(
    @Param('catalogItemId') catalogItemId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateCatalogItemDto,
  ): Promise<CatalogItemResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.updateItem(catalogItemId, dto, organizationId),
    );
  }

  @Delete('catalog-items/:catalogItemId')
  @Roles({ menu: ['delete'] }, 'catalogItemId')
  @Audit('catalogItem', { param: 'catalogItemId' })
  @ApiOperation({ summary: '刪除本店獨家目錄品項' })
  async deleteItem(
    @Param('catalogItemId') catalogItemId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<CatalogItemResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.deleteItem(catalogItemId, organizationId),
    );
  }

  @Post('catalog-items/:catalogItemId/combo-groups')
  @Roles({ menu: ['create'] }, 'catalogItemId')
  @Audit(...CREATED_CATALOG_ITEM_COMBO_GROUP_AUDIT)
  @ApiOperation({ summary: '在本店獨家目錄品項建立套餐群組' })
  async createComboGroup(
    @Param('catalogItemId') catalogItemId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateCatalogItemComboGroupDto,
  ): Promise<CatalogItemComboGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.createComboGroup(
      catalogItemId,
      dto,
      organizationId,
    );
  }

  @Get('catalog-items/:catalogItemId/combo-groups')
  @Roles({ menu: ['read'] }, 'catalogItemId')
  @ApiOperation({ summary: '取得本店獨家目錄品項的所有套餐群組' })
  @ApiOkResponse({ type: CatalogItemComboGroupListResponseDto })
  async findAllComboGroups(
    @Param('catalogItemId') catalogItemId: string,
  ): Promise<CatalogItemComboGroupListResponseDto> {
    const data = await this.catalogService.comboGroups(catalogItemId);

    return { data, total: data.length };
  }

  @Patch('catalog-items/:catalogItemId/combo-groups/reorder')
  @Roles({ menu: ['update'] }, 'catalogItemId')
  @Audit('catalogItemComboGroup', { body: 'ids' })
  @ApiOperation({ summary: '重新排序本店獨家目錄品項的套餐群組' })
  async reorderComboGroups(
    @Param('catalogItemId') catalogItemId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    await this.catalogService.reorderComboGroups(
      catalogItemId,
      ids,
      organizationId,
    );
  }

  @Patch('catalog-combo-groups/:catalogItemComboGroupId')
  @Roles({ menu: ['update'] }, 'catalogItemComboGroupId')
  @Audit(...CATALOG_ITEM_COMBO_GROUP_AUDIT)
  @ApiOperation({ summary: '更新本店獨家套餐群組' })
  async updateComboGroup(
    @Param('catalogItemComboGroupId') catalogItemComboGroupId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateCatalogItemComboGroupDto,
  ): Promise<CatalogItemComboGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.updateComboGroup(
      catalogItemComboGroupId,
      dto,
      organizationId,
    );
  }

  @Delete('catalog-combo-groups/:catalogItemComboGroupId')
  @Roles({ menu: ['delete'] }, 'catalogItemComboGroupId')
  @Audit('catalogItemComboGroup', { param: 'catalogItemComboGroupId' })
  @ApiOperation({ summary: '刪除本店獨家套餐群組' })
  async deleteComboGroup(
    @Param('catalogItemComboGroupId') catalogItemComboGroupId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<CatalogItemComboGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.deleteComboGroup(
      catalogItemComboGroupId,
      organizationId,
    );
  }

  @Post('organizations/:organizationSlug/catalog/modifier-groups')
  @Roles({ menu: ['create'] }, 'organizationSlug')
  @Audit('catalogModifierGroup', { response: true })
  @ApiParam({ name: 'organizationSlug', type: String })
  @ApiOperation({ summary: '建立本店獨家目錄選項群組' })
  async createModifierGroup(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateCatalogModifierGroupDto,
  ): Promise<CatalogModifierGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.createModifierGroup(dto, organizationId);
  }

  @Patch('catalog-modifier-groups/:catalogModifierGroupId')
  @Roles({ menu: ['update'] }, 'catalogModifierGroupId')
  @Audit('catalogModifierGroup', { param: 'catalogModifierGroupId' })
  @ApiOperation({ summary: '更新本店獨家目錄選項群組' })
  async updateModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateCatalogModifierGroupDto,
  ): Promise<CatalogModifierGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.updateModifierGroup(
      catalogModifierGroupId,
      dto,
      organizationId,
    );
  }

  @Delete('catalog-modifier-groups/:catalogModifierGroupId')
  @Roles({ menu: ['delete'] }, 'catalogModifierGroupId')
  @Audit('catalogModifierGroup', { param: 'catalogModifierGroupId' })
  @ApiOperation({ summary: '刪除本店獨家目錄選項群組與其選項' })
  async deleteModifierGroup(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<CatalogModifierGroupResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return this.catalogService.deleteModifierGroup(
      catalogModifierGroupId,
      organizationId,
    );
  }

  @Post('catalog-modifier-groups/:catalogModifierGroupId/modifiers')
  @Roles({ menu: ['create'] }, 'catalogModifierGroupId')
  @Audit(...CREATED_CATALOG_MODIFIER_AUDIT)
  @ApiOperation({ summary: '在本店獨家目錄選項群組建立選項' })
  async createModifier(
    @Param('catalogModifierGroupId') catalogModifierGroupId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateCatalogModifierDto,
  ): Promise<CatalogModifierResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.createModifier(
        catalogModifierGroupId,
        dto,
        organizationId,
      ),
    );
  }

  @Patch('catalog-modifiers/:catalogModifierId')
  @Roles({ menu: ['update'] }, 'catalogModifierId')
  @Audit(...CATALOG_MODIFIER_AUDIT)
  @ApiOperation({ summary: '更新本店獨家目錄選項' })
  async updateModifier(
    @Param('catalogModifierId') catalogModifierId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateCatalogModifierDto,
  ): Promise<CatalogModifierResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.updateModifier(
        catalogModifierId,
        dto,
        organizationId,
      ),
    );
  }

  @Delete('catalog-modifiers/:catalogModifierId')
  @Roles({ menu: ['delete'] }, 'catalogModifierId')
  @Audit('catalogModifier', { param: 'catalogModifierId' })
  @ApiOperation({ summary: '刪除本店獨家目錄選項' })
  async deleteModifier(
    @Param('catalogModifierId') catalogModifierId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<CatalogModifierResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      await this.catalogService.deleteModifier(
        catalogModifierId,
        organizationId,
      ),
    );
  }
}
