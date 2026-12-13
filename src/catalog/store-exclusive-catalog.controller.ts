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
import { CatalogSectionResponseDto } from './dto/catalog-section-response.dto.js';
import { CreateCatalogSectionDto } from './dto/create-catalog-section.dto.js';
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
}
