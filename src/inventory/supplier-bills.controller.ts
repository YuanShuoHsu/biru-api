import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreateSupplierBillDto,
  PaySupplierBillDto,
  SupplierBillListResponseDto,
  SupplierBillQueryDto,
  SupplierBillResponseDto,
  SupplierBillSuggestionDto,
  SupplierBillSuggestionQueryDto,
  SupplierPayablesResponseDto,
  UpdateSupplierBillDto,
} from './dto/supplier-bill.dto.js';
import { SupplierBillsService } from './supplier-bills.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/inventory/supplier-bills')
export class SupplierBillsController {
  constructor(private readonly supplierBillsService: SupplierBillsService) {}

  @Get()
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: SupplierBillListResponseDto })
  @ApiOperation({
    summary: '查詢供應商帳單，預設未付款的在前、付款期限近的在前',
  })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: SupplierBillQueryDto,
  ): Promise<SupplierBillListResponseDto> {
    return this.supplierBillsService.findAll(organizationId, query);
  }

  @Get('payables')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: SupplierPayablesResponseDto })
  @ApiOperation({ summary: '查詢各供應商的未付合計、逾期金額與最近付款期限' })
  findPayables(
    @OrganizationId() organizationId: string,
  ): Promise<SupplierPayablesResponseDto> {
    return this.supplierBillsService.findPayables(organizationId);
  }

  @Get('suggestion')
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @ApiOkResponse({ type: SupplierBillSuggestionDto })
  @ApiOperation({
    summary: '依供應商付款條件與所選進貨單，推算付款期限與比對用的合計',
  })
  suggest(
    @OrganizationId() organizationId: string,
    @Query() query: SupplierBillSuggestionQueryDto,
  ): Promise<SupplierBillSuggestionDto> {
    return this.supplierBillsService.suggest(organizationId, query);
  }

  @Get(':supplierBillId')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: SupplierBillResponseDto })
  @ApiOperation({ summary: '查詢一張供應商帳單與所屬進貨單' })
  findOne(
    @OrganizationId() organizationId: string,
    @Param('supplierBillId') supplierBillId: string,
  ): Promise<SupplierBillResponseDto> {
    return this.supplierBillsService.findOne(organizationId, supplierBillId);
  }

  @Post()
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @Audit({ resource: 'supplierBill', idSource: { response: true } })
  @ApiCreatedResponse({ type: SupplierBillResponseDto })
  @ApiOperation({ summary: '登記供應商帳單，可包含多張進貨單（月結）' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateSupplierBillDto,
    @Session() session: UserSession,
  ): Promise<SupplierBillResponseDto> {
    return this.supplierBillsService.create(
      organizationId,
      dto,
      session.user.id,
    );
  }

  @Put(':supplierBillId')
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @Audit({ resource: 'supplierBill', idSource: { param: 'supplierBillId' } })
  @ApiOkResponse({ type: SupplierBillResponseDto })
  @ApiOperation({ summary: '更新供應商帳單的全部內容，不影響付款紀錄' })
  update(
    @OrganizationId() organizationId: string,
    @Param('supplierBillId') supplierBillId: string,
    @Body() dto: UpdateSupplierBillDto,
  ): Promise<SupplierBillResponseDto> {
    return this.supplierBillsService.update(
      organizationId,
      supplierBillId,
      dto,
    );
  }

  @Post(':supplierBillId/pay')
  @HttpCode(200)
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @Audit({ resource: 'supplierBill', idSource: { param: 'supplierBillId' } })
  @ApiOkResponse({ type: SupplierBillResponseDto })
  @ApiOperation({ summary: '標記帳單已付款' })
  pay(
    @OrganizationId() organizationId: string,
    @Param('supplierBillId') supplierBillId: string,
    @Body() dto: PaySupplierBillDto,
  ): Promise<SupplierBillResponseDto> {
    return this.supplierBillsService.setPayment(
      organizationId,
      supplierBillId,
      dto,
    );
  }

  @Post(':supplierBillId/unpay')
  @HttpCode(200)
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @Audit({ resource: 'supplierBill', idSource: { param: 'supplierBillId' } })
  @ApiOkResponse({ type: SupplierBillResponseDto })
  @ApiOperation({ summary: '取消帳單的已付款標記' })
  unpay(
    @OrganizationId() organizationId: string,
    @Param('supplierBillId') supplierBillId: string,
  ): Promise<SupplierBillResponseDto> {
    return this.supplierBillsService.setPayment(
      organizationId,
      supplierBillId,
      null,
    );
  }

  @Delete(':supplierBillId')
  @HttpCode(204)
  @Roles({ purchasing: ['settle'] }, 'organizationSlug')
  @Audit({ resource: 'supplierBill', idSource: { param: 'supplierBillId' } })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除供應商帳單，所屬進貨單回到未登記帳單' })
  remove(
    @OrganizationId() organizationId: string,
    @Param('supplierBillId') supplierBillId: string,
  ): Promise<void> {
    return this.supplierBillsService.remove(organizationId, supplierBillId);
  }
}
