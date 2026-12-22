import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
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
import { I18nLang } from 'nestjs-i18n';

import {
  Audit,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { toLanguage } from '../common/utils/language.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import {
  ApiQrCardPdf,
  qrCardPdfFile,
} from '../orders/qr-card-pdf.decorator.js';

import {
  CreatePurchaseOrderDto,
  PurchaseOrderListResponseDto,
  PurchaseOrderQueryDto,
  PurchaseOrderResponseDto,
  SubmitPurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './dto/purchase-order.dto.js';
import { purchaseOrderPdfName } from './purchase-order-pdf.service.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';

const ITEMS_OF_PARAM: AuditTarget = {
  resource: 'purchaseOrder',
  idSource: { column: 'purchaseOrderId', param: 'purchaseOrderId' },
  via: { table: 'purchaseOrderItem', ownerColumn: 'purchaseOrderId' },
};

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/inventory/purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly purchaseOrdersService: PurchaseOrdersService) {}

  @Get()
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: PurchaseOrderListResponseDto })
  @ApiOperation({ summary: '查詢採購單列表，預設新的在前' })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: PurchaseOrderQueryDto,
  ): Promise<PurchaseOrderListResponseDto> {
    return this.purchaseOrdersService.findAll(organizationId, query);
  }

  @Get(':purchaseOrderId')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({ summary: '查詢一張採購單與其明細' })
  findOne(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.findOne(organizationId, purchaseOrderId);
  }

  @Get(':purchaseOrderId/pdf')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '下載採購單 PDF（A4）' })
  @ApiQrCardPdf()
  async pdf(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.purchaseOrdersService.pdf(
        organizationId,
        purchaseOrderId,
        toLanguage(lang),
      ),
      purchaseOrderPdfName(purchaseOrderId),
    );
  }

  @Post()
  @Roles({ purchasing: ['create'] }, 'organizationSlug')
  @Audit(
    { resource: 'purchaseOrder', idSource: { response: true } },
    {
      resource: 'purchaseOrder',
      idSource: { column: 'purchaseOrderId', response: true },
      via: { table: 'purchaseOrderItem', ownerColumn: 'purchaseOrderId' },
    },
  )
  @ApiCreatedResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({ summary: '建立採購單草稿，單價取食材目前的包裝價格' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreatePurchaseOrderDto,
    @Session() session: UserSession,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.create(
      organizationId,
      dto,
      session.user.id,
    );
  }

  @Patch(':purchaseOrderId')
  @Roles({ purchasing: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'purchaseOrder', idSource: { param: 'purchaseOrderId' } },
    ITEMS_OF_PARAM,
  )
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({
    summary: '修改採購單草稿；帶明細時整份替換，單價重新取食材目前的包裝價格',
  })
  update(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
    @Body() dto: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.update(
      organizationId,
      purchaseOrderId,
      dto,
    );
  }

  @Post(':purchaseOrderId/submit')
  @HttpCode(200)
  @Roles({ purchasing: ['update'] }, 'organizationSlug')
  @Audit('purchaseOrder', { param: 'purchaseOrderId' })
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({
    summary:
      '送出採購單草稿；供應商有 email 時同時寄出附 PDF 的採購單，寄送失敗則維持草稿',
  })
  submit(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
    @Body() dto: SubmitPurchaseOrderDto,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.transition(
      organizationId,
      purchaseOrderId,
      'submit',
      dto.expectedUpdatedAt,
    );
  }

  @Post(':purchaseOrderId/cancel')
  @HttpCode(200)
  @Roles({ purchasing: ['update'] }, 'organizationSlug')
  @Audit('purchaseOrder', { param: 'purchaseOrderId' })
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({ summary: '取消尚未到貨的採購單' })
  cancel(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.transition(
      organizationId,
      purchaseOrderId,
      'cancel',
    );
  }

  @Post(':purchaseOrderId/close')
  @HttpCode(200)
  @Roles({ purchasing: ['update'] }, 'organizationSlug')
  @Audit('purchaseOrder', { param: 'purchaseOrderId' })
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  @ApiOperation({
    summary: '結案部分到貨的採購單；供應商不再補送剩下的品項時使用',
  })
  close(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
  ): Promise<PurchaseOrderResponseDto> {
    return this.purchaseOrdersService.transition(
      organizationId,
      purchaseOrderId,
      'close',
    );
  }

  @Delete(':purchaseOrderId')
  @HttpCode(204)
  @Roles({ purchasing: ['delete'] }, 'organizationSlug')
  @Audit(
    { resource: 'purchaseOrder', idSource: { param: 'purchaseOrderId' } },
    ITEMS_OF_PARAM,
  )
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除採購單草稿' })
  remove(
    @OrganizationId() organizationId: string,
    @Param('purchaseOrderId') purchaseOrderId: string,
  ): Promise<void> {
    return this.purchaseOrdersService.remove(organizationId, purchaseOrderId);
  }
}
