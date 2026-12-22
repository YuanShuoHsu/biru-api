import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import { I18nLang } from 'nestjs-i18n';

import { Audit } from '../common/decorators/audit.decorator.js';
import { toLanguage } from '../common/utils/language.js';
import { languagesEnum } from '../db/schema/enums.js';
import { withImageRefUrl, withImageUrl } from '../images/image-url.js';

import { OrganizationId } from './decorators/organization-id.decorator.js';
import { HasPermission } from './decorators/permission.decorator.js';
import { Roles } from './decorators/roles.decorator.js';
import { MenuItemResponseDto } from './dto/menu-item-response.dto.js';
import { MenuResponseDto } from './dto/menu-response.dto.js';
import { OfferResponseDto } from './dto/offer-response.dto.js';
import { UpdateOfferAvailabilityDto } from './dto/update-offer-availability.dto.js';
import { UpdateMenuItemListingDto } from './dto/update-menu-item-listing.dto.js';
import { UpdateMenuDto } from './dto/update-menu.dto.js';
import { UpdateOfferDto } from './dto/update-offer.dto.js';
import { MenuEventsInterceptor } from './interceptors/menu-events.interceptor.js';
import { LocalPricingService } from './local-pricing.service.js';
import { notFoundError } from './menu-errors.js';
import { MenuPdfService } from './menu-pdf.service.js';
import { MenusService } from './menus.service.js';

@ApiTags('menus')
@ApiBearerAuth()
@Controller()
@UseInterceptors(MenuEventsInterceptor)
export class MenusController {
  constructor(
    private readonly menuPdfService: MenuPdfService,
    private readonly menusService: MenusService,
    private readonly localPricingService: LocalPricingService,
  ) {}

  @Get('organizations/:organizationId/menus')
  @Roles({ menu: ['read'] }, 'organizationId')
  @ApiOperation({ summary: '取得組織所有菜單' })
  async findAllMenus(
    @Param('organizationId') organizationId: string,
  ): Promise<MenuResponseDto[]> {
    const menus = await this.menusService.menus(organizationId);

    return menus.map((row) => withImageRefUrl('menu', row));
  }

  @Get('organizations/:organizationId/order-menu/pdf')
  @Roles({ menu: ['read'] }, 'organizationId')
  @ApiOperation({ summary: '下載 A4 點餐菜單 PDF' })
  @ApiQuery({
    name: 'lang',
    enum: languagesEnum.enumValues,
    required: false,
    description: '未帶或不支援時依 x-lang、Accept-Language',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async orderMenuPdf(
    @Param('organizationId') organizationId: string,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    const pdf = await this.menuPdfService.orderMenu(
      organizationId,
      toLanguage(lang),
    );

    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: 'inline; filename="menu.pdf"',
    });
  }

  @Get('organizations/:organizationId/dining-rules/pdf')
  @Roles({ menu: ['read'] }, 'organizationId')
  @ApiOperation({ summary: '下載 A4 用餐規定告示 PDF（菜單名稱與說明）' })
  @ApiQuery({
    name: 'lang',
    enum: languagesEnum.enumValues,
    required: false,
    description: '未帶或不支援時依 x-lang、Accept-Language',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async diningRulesPdf(
    @Param('organizationId') organizationId: string,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    const pdf = await this.menuPdfService.diningRules(
      organizationId,
      toLanguage(lang),
    );

    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: 'inline; filename="dining-rules.pdf"',
    });
  }

  @Get('menus/:menuId')
  @Roles({ menu: ['read'] }, 'menuId')
  @ApiOperation({ summary: '取得菜單詳情' })
  async findMenu(@Param('menuId') menuId: string): Promise<MenuResponseDto> {
    const result = await this.menusService.menu({ id: menuId });
    if (!result) throw notFoundError('menuNotFound');

    return withImageUrl('menu', result);
  }

  @Patch('menus/:menuId')
  @Roles({ menu: ['update'] }, 'menuId')
  @Audit('menu', { param: 'menuId' })
  @ApiOperation({ summary: '更新菜單' })
  async updateMenu(
    @Body() updateMenuDto: UpdateMenuDto,
    @Param('menuId') menuId: string,
  ): Promise<MenuResponseDto> {
    const updated = await this.menusService.updateMenu({
      where: { id: menuId },
      data: updateMenuDto,
    });

    return withImageUrl('menu', updated);
  }

  @Get('menu-items/:menuItemId')
  @Roles({ menu: ['read'] }, 'menuItemId')
  @ApiOperation({ summary: '取得菜單品項詳情' })
  async findMenuItem(
    @Param('menuItemId') menuItemId: string,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @OrganizationId() organizationId: string,
  ): Promise<MenuItemResponseDto> {
    const result = await this.menusService.menuItem(
      { id: menuItemId },
      organizationId,
      canReadPurchasing,
    );
    if (!result) throw notFoundError('menuItemNotFound');

    return result;
  }

  @Patch('menu-items/:menuItemId')
  @Roles({ menu: ['update'] }, 'menuItemId')
  // 同一支端點會一併寫入 offer（價格與供應狀態）
  @Audit(
    { resource: 'menuItem', idSource: { param: 'menuItemId' } },
    {
      resource: 'menuItem',
      idSource: { column: 'menuItemId', param: 'menuItemId' },
      via: { table: 'offer', ownerColumn: 'menuItemId' },
    },
  )
  @ApiOperation({
    summary: '更新本店上架設定與售價',
    description: '品項內容改在品牌目錄編輯',
  })
  async updateMenuItem(
    @Body() updateMenuItemDto: UpdateMenuItemListingDto,
    @Param('menuItemId') menuItemId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<MenuItemResponseDto> {
    await this.localPricingService.assertOfferPricing(
      organizationId,
      session.user.role === 'admin',
      updateMenuItemDto.offer,
      { menuItemId },
    );
    return this.menusService.updateMenuItem({
      where: { id: menuItemId },
      organizationId,
      data: updateMenuItemDto,
    });
  }

  @Delete('menu-items/:menuItemId')
  @Roles({ menu: ['delete'] }, 'menuItemId')
  @Audit('menuItem', { param: 'menuItemId' })
  @ApiOperation({
    summary: '從本店移除上架品項',
    description: '只移除本店的上架列與定價，品牌目錄的品項不受影響',
  })
  async deleteMenuItem(
    @Param('menuItemId') menuItemId: string,
  ): Promise<MenuItemResponseDto> {
    return this.menusService.deleteMenuItem({ id: menuItemId });
  }

  @Get('menu-items/:menuItemId/offers')
  @Roles({ menu: ['read'] }, 'menuItemId')
  @ApiOperation({ summary: '取得品項所有定價' })
  findAllOffers(
    @Param('menuItemId') menuItemId: string,
    @OrganizationId() organizationId: string,
  ): Promise<OfferResponseDto[]> {
    return this.menusService.menuItemOffers(menuItemId, organizationId);
  }

  @Patch('offers/:offerId')
  @Roles({ menu: ['update'] }, 'offerId')
  @Audit({
    resource: 'menuItem',
    idSource: { param: 'offerId' },
    via: { table: 'offer', ownerColumn: 'menuItemId' },
  })
  @ApiOperation({ summary: '更新品項定價' })
  async updateOffer(
    @Body() updateOfferDto: UpdateOfferDto,
    @Param('offerId') offerId: string,
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
  ): Promise<OfferResponseDto> {
    await this.localPricingService.assertOfferPricing(
      organizationId,
      session.user.role === 'admin',
      updateOfferDto,
      { offerId },
    );

    return this.menusService.updateOffer({
      where: { id: offerId },
      organizationId,
      data: updateOfferDto,
    });
  }

  @Patch('offers/:offerId/availability')
  @Roles({ itemAvailability: ['update'] }, 'offerId')
  @Audit({
    resource: 'menuItem',
    idSource: { param: 'offerId' },
    via: { table: 'offer', ownerColumn: 'menuItemId' },
  })
  @ApiOperation({ summary: '更新品項供應狀態與剩餘數量' })
  updateOfferAvailability(
    @Body() updateOfferAvailabilityDto: UpdateOfferAvailabilityDto,
    @Param('offerId') offerId: string,
    @OrganizationId() organizationId: string,
    @HasPermission({ menu: ['update'] }) canUpdateMenu: boolean,
  ): Promise<OfferResponseDto> {
    return this.menusService.updateOfferAvailability({
      where: { id: offerId },
      organizationId,
      data: updateOfferAvailabilityDto,
      canUpdateMenu,
    });
  }
}
