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
}
