import {
  Body,
  Controller,
  Delete,
  Param,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { withImageUrl } from '../images/image-url.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { MenuEventsInterceptor } from '../menus/interceptors/menu-events.interceptor.js';

import { CatalogService } from './catalog.service.js';
import { CatalogItemResponseDto } from './dto/catalog-item-response.dto.js';
import { CatalogModifierGroupResponseDto } from './dto/catalog-modifier-group-response.dto.js';
import { CatalogModifierResponseDto } from './dto/catalog-modifier-response.dto.js';
import { CatalogSectionResponseDto } from './dto/catalog-section-response.dto.js';
import { CreateStoreCatalogItemDto } from './dto/create-catalog-item.dto.js';
import { CreateCatalogModifierGroupDto } from './dto/create-catalog-modifier-group.dto.js';
import { CreateCatalogModifierDto } from './dto/create-catalog-modifier.dto.js';
import { CreateCatalogSectionDto } from './dto/create-catalog-section.dto.js';
import { UpdateCatalogItemDto } from './dto/update-catalog-item.dto.js';
import { UpdateCatalogModifierGroupDto } from './dto/update-catalog-modifier-group.dto.js';
import { UpdateCatalogModifierDto } from './dto/update-catalog-modifier.dto.js';
import { UpdateCatalogSectionDto } from './dto/update-catalog-section.dto.js';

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
    @Body() dto: CreateCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      'catalogSection',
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
    @Body() dto: UpdateCatalogSectionDto,
  ): Promise<CatalogSectionResponseDto> {
    await this.catalogService.assertLocalCatalogAllowed(
      organizationId,
      session.user.role === 'admin',
    );

    return withImageUrl(
      'catalogSection',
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
      'catalogSection',
      await this.catalogService.deleteSection(catalogSectionId, organizationId),
    );
  }

  @Post('organizations/:organizationSlug/catalog/items')
  @Roles({ menu: ['create'] }, 'organizationSlug')
  @Audit(
    { resource: 'catalogItem', idSource: { response: true } },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', response: true },
      via: {
        table: 'catalogItemModifierGroup',
        ownerColumn: 'catalogItemId',
      },
    },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', response: true },
      via: {
        table: 'catalogItemExcludedModifier',
        ownerColumn: 'catalogItemId',
      },
    },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', response: true },
      via: { table: 'catalogItemAddOn', ownerColumn: 'catalogItemId' },
    },
  )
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
      'catalogItem',
      await this.catalogService.createItem(
        catalogSectionId,
        dto,
        organizationId,
      ),
    );
  }

  @Patch('catalog-items/:catalogItemId')
  @Roles({ menu: ['update'] }, 'catalogItemId')
  @Audit(
    { resource: 'catalogItem', idSource: { param: 'catalogItemId' } },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', param: 'catalogItemId' },
      via: {
        table: 'catalogItemModifierGroup',
        ownerColumn: 'catalogItemId',
      },
    },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', param: 'catalogItemId' },
      via: {
        table: 'catalogItemExcludedModifier',
        ownerColumn: 'catalogItemId',
      },
    },
    {
      resource: 'catalogItem',
      idSource: { column: 'catalogItemId', param: 'catalogItemId' },
      via: { table: 'catalogItemAddOn', ownerColumn: 'catalogItemId' },
    },
  )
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
      'catalogItem',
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
      'catalogItem',
      await this.catalogService.deleteItem(catalogItemId, organizationId),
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
  @Audit(
    { resource: 'catalogModifier', idSource: { response: true } },
    {
      resource: 'catalogModifier',
      idSource: { column: 'catalogModifierId', response: true },
      via: { table: 'catalogModifierRule', ownerColumn: 'catalogModifierId' },
    },
  )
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
      'catalogModifier',
      await this.catalogService.createModifier(
        catalogModifierGroupId,
        dto,
        organizationId,
      ),
    );
  }

  @Patch('catalog-modifiers/:catalogModifierId')
  @Roles({ menu: ['update'] }, 'catalogModifierId')
  @Audit(
    { resource: 'catalogModifier', idSource: { param: 'catalogModifierId' } },
    {
      resource: 'catalogModifier',
      idSource: { column: 'catalogModifierId', param: 'catalogModifierId' },
      via: { table: 'catalogModifierRule', ownerColumn: 'catalogModifierId' },
    },
  )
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
      'catalogModifier',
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
      'catalogModifier',
      await this.catalogService.deleteModifier(
        catalogModifierId,
        organizationId,
      ),
    );
  }
}
