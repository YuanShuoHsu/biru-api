import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { withImageRefUrl } from '../images/image-url.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { StoreCatalogItemPaginationQueryDto } from './dto/store-catalog-item-pagination-query.dto.js';
import { StoreCatalogItemListResponseDto } from './dto/store-catalog-item-response.dto.js';
import { StoreCatalogModifierListResponseDto } from './dto/store-catalog-modifier-response.dto.js';
import { StoreCatalogSectionListResponseDto } from './dto/store-catalog-section-response.dto.js';
import { StoreCatalogService } from './store-catalog.service.js';

@ApiTags('catalog')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/catalog')
export class StoreCatalogController {
  constructor(private readonly storeCatalogService: StoreCatalogService) {}

  @Get()
  @Roles({ menu: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '取得品牌與本店獨家的目錄品項，附本店上架狀態' })
  @ApiOkResponse({ type: StoreCatalogItemListResponseDto })
  async findAll(
    @OrganizationId() organizationId: string,
    @Query() query: StoreCatalogItemPaginationQueryDto,
  ): Promise<StoreCatalogItemListResponseDto> {
    const { data, total } = await this.storeCatalogService.items(
      organizationId,
      query,
    );

    return {
      data: data.map((row) => withImageRefUrl('catalogItem', row)),
      total,
    };
  }

  @Get('sections')
  @Roles({ menu: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '取得品牌與本店獨家的目錄分類，附本店設定' })
  @ApiOkResponse({ type: StoreCatalogSectionListResponseDto })
  async findAllSections(
    @OrganizationId() organizationId: string,
  ): Promise<StoreCatalogSectionListResponseDto> {
    const data = await this.storeCatalogService.sections(organizationId);

    return {
      data: data.map((row) => withImageRefUrl('catalogSection', row)),
      total: data.length,
    };
  }

  @Get('modifiers')
  @Roles({ menu: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '取得品牌與本店獨家的目錄選項，附本店設定' })
  @ApiOkResponse({ type: StoreCatalogModifierListResponseDto })
  async findAllModifiers(
    @OrganizationId() organizationId: string,
  ): Promise<StoreCatalogModifierListResponseDto> {
    const data = await this.storeCatalogService.modifiers(organizationId);

    return {
      data: data.map((row) => withImageRefUrl('catalogModifier', row)),
      total: data.length,
    };
  }
}
