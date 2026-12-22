import {
  Body,
  Controller,
  Param,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { withImageUrl } from '../images/image-url.js';

import { OrganizationId } from './decorators/organization-id.decorator.js';
import { HasPermission } from './decorators/permission.decorator.js';
import { Roles } from './decorators/roles.decorator.js';
import { MenuItemResponseDto } from './dto/menu-item-response.dto.js';
import { MenuSectionResponseDto } from './dto/menu-section-response.dto.js';
import { ModifierResponseDto } from './dto/modifier-response.dto.js';
import {
  CreateMenuItemListingDto,
  UpdateCatalogModifierSettingsDto,
  UpdateCatalogSectionSettingsDto,
} from './dto/store-listing.dto.js';
import { UpdateModifierAvailabilityDto } from './dto/update-offer-availability.dto.js';
import { MenuEventsInterceptor } from './interceptors/menu-events.interceptor.js';
import { LocalPricingService } from './local-pricing.service.js';
import { MenusService } from './menus.service.js';

@ApiTags('menus')
@ApiBearerAuth()
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug')
@UseInterceptors(MenuEventsInterceptor)
export class StoreMenuController {
  constructor(
    private readonly menusService: MenusService,
    private readonly localPricingService: LocalPricingService,
  ) {}

  @Post('menu-items')
  @Roles({ menu: ['create'] }, 'organizationSlug')
  @Audit(
    { resource: 'menuItem', idSource: { response: true } },
    {
      resource: 'menuItem',
      idSource: { column: 'menuItemId', response: true },
      via: { table: 'offer', ownerColumn: 'menuItemId' },
    },
  )
  @ApiOperation({
    summary: '在本店上架目錄品項',
    description: '同時建立本店定價；售價省略或為 null 時跟隨品牌建議售價',
  })
  async createListing(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateMenuItemListingDto,
  ): Promise<MenuItemResponseDto> {
    await this.localPricingService.assertOfferPricing(
      organizationId,
      session.user.role === 'admin',
      dto.offer,
      null,
    );

    return withImageUrl(
      'menuItem',
      await this.menusService.createListing(organizationId, dto),
    );
  }

  @Put('catalog-sections/:catalogSectionId/settings')
  @Roles({ menu: ['update'] }, 'organizationSlug')
  @Audit('menuSection', {
    column: 'catalogSectionId',
    param: 'catalogSectionId',
  })
  @ApiOperation({
    summary: '設定目錄分類在本店的出單與隱藏',
    description: '沒送的欄位維持原值；本店還沒有設定時建立',
  })
  async updateSectionSettings(
    @OrganizationId() organizationId: string,
    @Param('catalogSectionId') catalogSectionId: string,
    @Body() dto: UpdateCatalogSectionSettingsDto,
  ): Promise<MenuSectionResponseDto> {
    return withImageUrl(
      'menuSection',
      await this.menusService.updateSectionSettings(
        organizationId,
        catalogSectionId,
        dto,
      ),
    );
  }

  @Put('catalog-modifiers/:catalogModifierId/settings')
  @Roles({ menu: ['update'] }, 'organizationSlug')
  @Audit('modifier', {
    column: 'catalogModifierId',
    param: 'catalogModifierId',
  })
  @ApiOperation({
    summary: '設定目錄選項在本店的加價與點餐模式',
    description: '沒送的欄位維持原值；本店還沒有設定時建立',
  })
  async updateModifierSettings(
    @OrganizationId() organizationId: string,
    @Param('catalogModifierId') catalogModifierId: string,
    @Session() session: UserSession,
    @Body() dto: UpdateCatalogModifierSettingsDto,
  ): Promise<ModifierResponseDto> {
    await this.localPricingService.assertModifierPricing(
      organizationId,
      session.user.role === 'admin',
      dto.priceAdjustment,
      catalogModifierId,
    );

    return withImageUrl(
      'modifier',
      await this.menusService.updateModifierSettings(
        organizationId,
        catalogModifierId,
        dto,
      ),
    );
  }

  @Put('catalog-modifiers/:catalogModifierId/availability')
  @Roles({ itemAvailability: ['update'] }, 'organizationSlug')
  @Audit('modifier', {
    column: 'catalogModifierId',
    param: 'catalogModifierId',
  })
  @ApiOperation({ summary: '更新目錄選項在本店的供應狀態與剩餘數量' })
  async updateModifierAvailability(
    @OrganizationId() organizationId: string,
    @Param('catalogModifierId') catalogModifierId: string,
    @HasPermission({ menu: ['update'] }) canUpdateMenu: boolean,
    @Body() dto: UpdateModifierAvailabilityDto,
  ): Promise<ModifierResponseDto> {
    return withImageUrl(
      'modifier',
      await this.menusService.updateCatalogModifierAvailability({
        organizationId,
        catalogModifierId,
        data: dto,
        canUpdateMenu,
      }),
    );
  }
}
