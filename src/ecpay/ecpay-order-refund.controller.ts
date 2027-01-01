import {
  CreateOrderRefundDto,
  OrderRefundDto,
  OrderRefundPreviewDto,
  PreviewOrderRefundDto,
} from './dto/order-refund.dto.js';

import { EcpayOrderRefundService } from './services/ecpay-order-refund.service.js';

import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

@ApiTags('orders')
@Controller('organizations/:organizationSlug/orders/:orderId/refunds')
export class EcpayOrderRefundController {
  constructor(
    private readonly ecpayOrderRefundService: EcpayOrderRefundService,
  ) {}

  @Get()
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: [OrderRefundDto] })
  @ApiOperation({ summary: '查詢訂單的退款紀錄' })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
  ): Promise<OrderRefundDto[]> {
    return this.ecpayOrderRefundService.findByOrder(organizationSlug, orderId);
  }

  @Post('preview')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: OrderRefundPreviewDto })
  @ApiOperation({ summary: '試算這批品項會退多少，不會真的退款' })
  preview(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() dto: PreviewOrderRefundDto,
  ): Promise<OrderRefundPreviewDto> {
    return this.ecpayOrderRefundService.previewRefund(
      organizationSlug,
      orderId,
      dto,
    );
  }

  @Post()
  @Roles({ refund: ['create'] }, 'organizationSlug')
  @Audit(
    { resource: 'order', idSource: { param: 'orderId' } },
    {
      resource: 'order',
      idSource: { column: 'orderId', param: 'orderId' },
      via: { table: 'refund', ownerColumn: 'orderId' },
    },
    { resource: 'invoice', idSource: { column: 'orderId', param: 'orderId' } },
  )
  @ApiCreatedResponse({ type: OrderRefundDto })
  @ApiOperation({
    summary:
      '退款（省略 items 為整單全額退）；非信用卡付款方式僅登錄，需另至綠界後台或直接退現',
  })
  refund(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() dto: CreateOrderRefundDto,
    @Session() session: UserSession | null,
  ): Promise<OrderRefundDto> {
    return this.ecpayOrderRefundService.refundOrder(
      organizationSlug,
      orderId,
      dto,
      session?.user.id,
    );
  }

  @Post(':refundId/invoice/retry')
  @HttpCode(200)
  @Roles({ refund: ['create'] }, 'organizationSlug')
  @Audit(
    {
      resource: 'order',
      idSource: { column: 'orderId', param: 'orderId' },
      via: { table: 'refund', ownerColumn: 'orderId' },
    },
    { resource: 'invoice', idSource: { column: 'orderId', param: 'orderId' } },
  )
  @ApiOkResponse({ type: OrderRefundDto })
  @ApiConflictResponse({
    description: '這筆退款的發票已處理完，或系統會自動重試',
  })
  @ApiOperation({
    summary:
      '重新處理退款的發票：綠界已有相同金額的折讓就補記單號，沒有就開立折讓；錯誤訊息列出對不到任何退款的折讓時，先作廢那些再開立（只限系統不會自動重試的退款）',
  })
  retryInvoice(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Param('refundId') refundId: string,
  ): Promise<OrderRefundDto> {
    return this.ecpayOrderRefundService.retryInvoiceSettlement(
      organizationSlug,
      orderId,
      refundId,
    );
  }
}
