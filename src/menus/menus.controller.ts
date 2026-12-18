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
import { OrderTicketPrinterOptionDto } from '../orders/dto/order-ticket.dto.js';

import { OrganizationId } from './decorators/organization-id.decorator.js';
import { HasPermission } from './decorators/permission.decorator.js';
import { Roles } from './decorators/roles.decorator.js';
import { AddOnPaginationQueryDto } from './dto/add-on-pagination-query.dto.js';
import { MenuItemAddOnListResponseDto } from './dto/menu-item-add-on-response.dto.js';
import { MenuItemModifierGroupListResponseDto } from './dto/menu-item-modifier-group-response.dto.js';
import { MenuItemPaginationQueryDto } from './dto/menu-item-pagination-query.dto.js';
import {
  MenuItemListResponseDto,
  MenuItemResponseDto,
} from './dto/menu-item-response.dto.js';
import { MenuResponseDto } from './dto/menu-response.dto.js';
import { MenuSectionPaginationQueryDto } from './dto/menu-section-pagination-query.dto.js';
import {
  MenuSectionListResponseDto,
  MenuSectionResponseDto,
} from './dto/menu-section-response.dto.js';
import { ModifierGroupPaginationQueryDto } from './dto/modifier-group-pagination-query.dto.js';
import {
  ModifierGroupListResponseDto,
  ModifierGroupResponseDto,
} from './dto/modifier-group-response.dto.js';
import { ModifierPaginationQueryDto } from './dto/modifier-pagination-query.dto.js';
import {
  ModifierListResponseDto,
  ModifierResponseDto,
} from './dto/modifier-response.dto.js';
import { OfferResponseDto } from './dto/offer-response.dto.js';
import {
  UpdateModifierAvailabilityDto,
  UpdateOfferAvailabilityDto,
} from './dto/update-offer-availability.dto.js';
import { UpdateMenuItemListingDto } from './dto/update-menu-item-listing.dto.js';
import { UpdateMenuSectionSettingsDto } from './dto/update-menu-section-settings.dto.js';
import { UpdateMenuDto } from './dto/update-menu.dto.js';
import { UpdateOfferDto } from './dto/update-offer.dto.js';
import { MenuEventsInterceptor } from './interceptors/menu-events.interceptor.js';
import { LocalPricingService } from './local-pricing.service.js';
import { MovedToCatalog } from './decorators/moved-to-catalog.decorator.js';
import { movedToCatalogError, notFoundError } from './menu-errors.js';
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

  @Post('menus/:menuId/menu-sections')
  @Roles({ menu: ['create'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '建立菜單分類（已停用）', deprecated: true })
  createMenuSection(): never {
    throw movedToCatalogError();
  }

  @Get('menus/:menuId/menu-sections')
  @Roles({ menu: ['read'] }, 'menuId')
  @ApiOperation({ summary: '取得菜單所有分類' })
  @ApiOkResponse({ type: MenuSectionListResponseDto })
  async findAllMenuSections(
    @Param('menuId') menuId: string,
    @Query() query: MenuSectionPaginationQueryDto,
  ): Promise<MenuSectionListResponseDto> {
    const { data, total } = await this.menusService.menuSections(menuId, query);

    return {
      data: data.map((row) => withImageRefUrl('menuSection', row)),
      total,
    };
  }

  @Get('menus/:menuId/order-ticket-printers')
  @Roles({ menu: ['read'] }, 'menuId')
  @ApiOperation({ summary: '分類與品項可指定的工作單印表機' })
  findOrderTicketPrinters(
    @Param('menuId') menuId: string,
  ): Promise<OrderTicketPrinterOptionDto[]> {
    return this.menusService.orderTicketPrinters(menuId);
  }

  @Patch('menus/:menuId/menu-sections/reorder')
  @Roles({ menu: ['update'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '重新排序菜單分類（已停用）', deprecated: true })
  reorderMenuSections(): never {
    throw movedToCatalogError();
  }

  @Get('menu-sections/:sectionId')
  @Roles({ menu: ['read'] }, 'sectionId')
  @ApiOperation({ summary: '取得菜單分類詳情' })
  async findMenuSection(
    @Param('sectionId') sectionId: string,
  ): Promise<MenuSectionResponseDto> {
    const result = await this.menusService.menuSection({ id: sectionId });
    if (!result) throw notFoundError('menuSectionNotFound');

    return withImageUrl('menuSection', result);
  }

  @Patch('menu-sections/:sectionId')
  @Roles({ menu: ['update'] }, 'sectionId')
  @Audit('menuSection', { param: 'sectionId' })
  @ApiOperation({
    summary: '更新本店分類的出單設定',
    description: '分類內容改在品牌目錄編輯',
  })
  async updateMenuSection(
    @Body() updateMenuSectionDto: UpdateMenuSectionSettingsDto,
    @Param('sectionId') sectionId: string,
  ): Promise<MenuSectionResponseDto> {
    const updated = await this.menusService.updateMenuSection({
      where: { id: sectionId },
      data: updateMenuSectionDto,
    });

    return withImageUrl('menuSection', updated);
  }

  @Delete('menus/:menuId/menu-sections')
  @Roles({ menu: ['delete'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '批次刪除菜單分類（已停用）', deprecated: true })
  deleteMenuSections(): never {
    throw movedToCatalogError();
  }

  @Delete('menu-sections/:sectionId')
  @Roles({ menu: ['delete'] }, 'sectionId')
  @MovedToCatalog()
  @ApiOperation({ summary: '刪除菜單分類（已停用）', deprecated: true })
  deleteMenuSection(): never {
    throw movedToCatalogError();
  }

  @Post('menu-sections/:sectionId/menu-items')
  @Roles({ menu: ['create'] }, 'sectionId')
  @MovedToCatalog()
  @ApiOperation({ summary: '建立菜單品項（已停用）', deprecated: true })
  createMenuItem(): never {
    throw movedToCatalogError();
  }

  @Get('menu-sections/:sectionId/menu-items')
  @Roles({ menu: ['read'] }, 'sectionId')
  @ApiOperation({ summary: '取得分類所有品項' })
  @ApiOkResponse({ type: MenuItemListResponseDto })
  async findAllMenuSectionItems(
    @Param('sectionId') sectionId: string,
    @Query() query: MenuItemPaginationQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
    @OrganizationId() organizationId: string,
  ): Promise<MenuItemListResponseDto> {
    const { data, total } = await this.menusService.menuSectionItems(
      sectionId,
      organizationId,
      query,
      canReadPurchasing,
    );

    return {
      data: data.map((row) => withImageRefUrl('menuItem', row)),
      total,
    };
  }

  @Patch('menu-sections/:sectionId/menu-items/reorder')
  @Roles({ menu: ['update'] }, 'sectionId')
  @MovedToCatalog()
  @ApiOperation({ summary: '重新排序菜單品項（已停用）', deprecated: true })
  reorderMenuItems(): never {
    throw movedToCatalogError();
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

    return withImageUrl('menuItem', result);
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
    const updated = await this.menusService.updateMenuItem({
      where: { id: menuItemId },
      organizationId,
      data: updateMenuItemDto,
    });

    return withImageUrl('menuItem', updated);
  }

  @Delete('menu-sections/:sectionId/menu-items')
  @Roles({ menu: ['delete'] }, 'sectionId')
  @MovedToCatalog()
  @ApiOperation({ summary: '批次刪除品項（已停用）', deprecated: true })
  deleteMenuItems(): never {
    throw movedToCatalogError();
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
    const deleted = await this.menusService.deleteMenuItem({ id: menuItemId });

    return withImageUrl('menuItem', deleted);
  }

  @Post('menu-items/:menuItemId/offers')
  @Roles({ menu: ['create'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '建立品項定價（已停用）', deprecated: true })
  createOffer(): never {
    throw movedToCatalogError();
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

  @Delete('offers/:offerId')
  @Roles({ menu: ['delete'] }, 'offerId')
  @MovedToCatalog()
  @ApiOperation({ summary: '刪除品項定價（已停用）', deprecated: true })
  deleteOffer(): never {
    throw movedToCatalogError();
  }

  @Post('menu-items/:menuItemId/add-ons')
  @Roles({ menu: ['create'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '新增品項加購（已停用）', deprecated: true })
  createMenuItemAddOn(): never {
    throw movedToCatalogError();
  }

  @Get('menu-items/:menuItemId/add-ons')
  @Roles({ menu: ['read'] }, 'menuItemId')
  @ApiOperation({ summary: '取得品項所有加購' })
  @ApiOkResponse({ type: MenuItemAddOnListResponseDto })
  findAllMenuItemAddOns(
    @Param('menuItemId') menuItemId: string,
    @Query() query: AddOnPaginationQueryDto,
  ): Promise<MenuItemAddOnListResponseDto> {
    return this.menusService.menuItemAddOns(menuItemId, query);
  }

  @Patch('menu-items/:menuItemId/add-ons/reorder')
  @Roles({ menu: ['update'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '重新排序品項加購（已停用）', deprecated: true })
  reorderMenuItemAddOns(): never {
    throw movedToCatalogError();
  }

  @Patch('menu-items/:menuItemId/add-ons/:addOnId')
  @Roles({ menu: ['update'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '更新品項加購（已停用）', deprecated: true })
  updateMenuItemAddOn(): never {
    throw movedToCatalogError();
  }

  @Delete('menu-items/:menuItemId/add-ons')
  @Roles({ menu: ['delete'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '批次刪除品項加購（已停用）', deprecated: true })
  deleteMenuItemAddOns(): never {
    throw movedToCatalogError();
  }

  @Delete('menu-items/:menuItemId/add-ons/:addOnId')
  @Roles({ menu: ['delete'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '刪除品項加購（已停用）', deprecated: true })
  deleteMenuItemAddOn(): never {
    throw movedToCatalogError();
  }

  @Post('menus/:menuId/modifier-groups')
  @Roles({ menu: ['create'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '建立選項群組（已停用）', deprecated: true })
  createModifierGroup(): never {
    throw movedToCatalogError();
  }

  @Get('menus/:menuId/modifier-groups')
  @Roles({ menu: ['read'] }, 'menuId')
  @ApiOperation({ summary: '取得菜單所有選項群組' })
  @ApiOkResponse({ type: ModifierGroupListResponseDto })
  findAllModifierGroups(
    @Param('menuId') menuId: string,
    @Query() query: ModifierGroupPaginationQueryDto,
  ): Promise<ModifierGroupListResponseDto> {
    return this.menusService.modifierGroups(menuId, query);
  }

  @Patch('menus/:menuId/modifier-groups/reorder')
  @Roles({ menu: ['update'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '重新排序選項群組（已停用）', deprecated: true })
  reorderModifierGroups(): never {
    throw movedToCatalogError();
  }

  @Get('modifier-groups/:groupId')
  @Roles({ menu: ['read'] }, 'groupId')
  @ApiOperation({ summary: '取得選項群組詳情' })
  async findModifierGroup(
    @Param('groupId') groupId: string,
  ): Promise<ModifierGroupResponseDto> {
    const result = await this.menusService.modifierGroup({ id: groupId });
    if (!result) throw notFoundError('modifierGroupNotFound');

    return result;
  }

  @Patch('modifier-groups/:groupId')
  @Roles({ menu: ['update'] }, 'groupId')
  @MovedToCatalog()
  @ApiOperation({ summary: '更新選項群組（已停用）', deprecated: true })
  updateModifierGroup(): never {
    throw movedToCatalogError();
  }

  @Delete('menus/:menuId/modifier-groups')
  @Roles({ menu: ['delete'] }, 'menuId')
  @MovedToCatalog()
  @ApiOperation({ summary: '批次刪除選項群組（已停用）', deprecated: true })
  deleteModifierGroups(): never {
    throw movedToCatalogError();
  }

  @Delete('modifier-groups/:groupId')
  @Roles({ menu: ['delete'] }, 'groupId')
  @MovedToCatalog()
  @ApiOperation({ summary: '刪除選項群組（已停用）', deprecated: true })
  deleteModifierGroup(): never {
    throw movedToCatalogError();
  }

  @Post('modifier-groups/:groupId/modifiers')
  @Roles({ menu: ['create'] }, 'groupId')
  @MovedToCatalog()
  @ApiOperation({ summary: '建立選項（已停用）', deprecated: true })
  createModifier(): never {
    throw movedToCatalogError();
  }

  @Get('modifier-groups/:groupId/modifiers')
  @Roles({ menu: ['read'] }, 'groupId')
  @ApiOperation({ summary: '取得群組所有選項' })
  @ApiOkResponse({ type: ModifierListResponseDto })
  async findAllModifiers(
    @Param('groupId') groupId: string,
    @Query() query: ModifierPaginationQueryDto,
    @OrganizationId() organizationId: string,
  ): Promise<ModifierListResponseDto> {
    const { data, total } = await this.menusService.modifiers(
      groupId,
      organizationId,
      query,
    );

    return {
      data: data.map((row) => withImageRefUrl('modifier', row)),
      total,
    };
  }

  @Patch('modifier-groups/:groupId/modifiers/reorder')
  @Roles({ menu: ['update'] }, 'groupId')
  @MovedToCatalog()
  @ApiOperation({ summary: '重新排序選項（已停用）', deprecated: true })
  reorderModifiers(): never {
    throw movedToCatalogError();
  }

  @Get('modifiers/:modifierId')
  @Roles({ menu: ['read'] }, 'modifierId')
  @ApiOperation({ summary: '取得選項詳情' })
  async findModifier(
    @Param('modifierId') modifierId: string,
    @OrganizationId() organizationId: string,
  ): Promise<ModifierResponseDto> {
    const result = await this.menusService.modifier(
      { id: modifierId },
      organizationId,
    );

    return withImageUrl('modifier', result);
  }

  @Patch('modifiers/:modifierId')
  @Roles({ menu: ['update'] }, 'modifierId')
  @MovedToCatalog()
  @ApiOperation({ summary: '更新選項（已停用）', deprecated: true })
  updateModifier(): never {
    throw movedToCatalogError();
  }

  @Patch('modifiers/:modifierId/availability')
  @Roles({ itemAvailability: ['update'] }, 'modifierId')
  @Audit('modifier', { param: 'modifierId' })
  @ApiOperation({ summary: '更新選項供應狀態與剩餘數量' })
  async updateModifierAvailability(
    @Body() updateModifierAvailabilityDto: UpdateModifierAvailabilityDto,
    @Param('modifierId') modifierId: string,
    @OrganizationId() organizationId: string,
    @HasPermission({ menu: ['update'] }) canUpdateMenu: boolean,
  ): Promise<ModifierResponseDto> {
    const updated = await this.menusService.updateModifierAvailability({
      where: { id: modifierId },
      organizationId,
      data: updateModifierAvailabilityDto,
      canUpdateMenu,
    });

    return withImageUrl('modifier', updated);
  }

  @Delete('modifier-groups/:groupId/modifiers')
  @Roles({ menu: ['delete'] }, 'groupId')
  @MovedToCatalog()
  @ApiOperation({ summary: '批次刪除選項（已停用）', deprecated: true })
  deleteModifiers(): never {
    throw movedToCatalogError();
  }

  @Delete('modifiers/:modifierId')
  @Roles({ menu: ['delete'] }, 'modifierId')
  @MovedToCatalog()
  @ApiOperation({ summary: '刪除選項（已停用）', deprecated: true })
  deleteModifier(): never {
    throw movedToCatalogError();
  }

  @Post('menu-items/:menuItemId/modifier-groups')
  @Roles({ menu: ['create'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({ summary: '為品項掛上選項群組（已停用）', deprecated: true })
  createMenuItemModifierGroup(): never {
    throw movedToCatalogError();
  }

  @Get('menu-items/:menuItemId/modifier-groups')
  @Roles({ menu: ['read'] }, 'menuItemId')
  @ApiOperation({ summary: '取得品項已掛上的選項群組' })
  @ApiOkResponse({ type: MenuItemModifierGroupListResponseDto })
  findAllMenuItemModifierGroups(
    @Param('menuItemId') menuItemId: string,
    @Query() query: ModifierGroupPaginationQueryDto,
  ): Promise<MenuItemModifierGroupListResponseDto> {
    return this.menusService.menuItemModifierGroups(menuItemId, query);
  }

  @Patch('menu-items/:menuItemId/modifier-groups/reorder')
  @Roles({ menu: ['update'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({
    summary: '重新排序品項的選項群組（已停用）',
    deprecated: true,
  })
  reorderMenuItemModifierGroups(): never {
    throw movedToCatalogError();
  }

  @Delete('menu-items/:menuItemId/modifier-groups')
  @Roles({ menu: ['delete'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({
    summary: '批次解除品項的選項群組掛載（已停用）',
    deprecated: true,
  })
  deleteMenuItemModifierGroups(): never {
    throw movedToCatalogError();
  }

  @Delete('menu-items/:menuItemId/modifier-groups/:linkId')
  @Roles({ menu: ['delete'] }, 'menuItemId')
  @MovedToCatalog()
  @ApiOperation({
    summary: '解除品項的選項群組掛載（已停用）',
    deprecated: true,
  })
  deleteMenuItemModifierGroup(): never {
    throw movedToCatalogError();
  }
}
