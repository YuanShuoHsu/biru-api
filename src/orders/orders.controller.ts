import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { Audit } from '../common/decorators/audit.decorator.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { orderStatusEnum, type OrderStatus } from '../db/schema/orders.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { AdminOrderBoardColumnDto } from './dto/admin-order-board-response.dto.js';
import {
  AdminOrderListResponseDto,
  AdminOrderResponseDto,
} from './dto/admin-order-response.dto.js';
import { ApplyTransitionsDto } from './dto/apply-transitions.dto.js';
import {
  CreateOrderCustomerDto,
  CreateOrderDto,
} from './dto/create-order.dto.js';
import {
  ExpectedPointsDto,
  ExpectedPointsResponseDto,
} from './dto/expected-points.dto.js';
import {
  KitchenOrderResponseDto,
  KitchenOrdersQueryDto,
} from './dto/kitchen-orders.dto.js';
import { OrderBoardItemDto } from './dto/order-board-response.dto.js';
import {
  OrderExportQueryDto,
  OrderPaginationQueryDto,
} from './dto/order-pagination-query.dto.js';
import { PrepEstimateQueryDto } from './dto/prep-estimate-query.dto.js';
import {
  PrepEstimateResponseDto,
  PrepTimeResponseDto,
} from './dto/prep-estimate-response.dto.js';
import {
  CreateOrderResponseDto,
  OrderItemResponseDto,
  OrderReceiptResponseDto,
  OrderResponseDto,
} from './dto/order-response.dto.js';
import { SetOrderItemPreparedDto } from './dto/set-order-item-prepared.dto.js';
import { orderAccessToken } from './order-access-token.js';
import { OrderCsvService } from './order-csv.service.js';
import {
  ORDER_QR_SESSION_COOKIE,
  setOrderQrSessionCookie,
} from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';

@AllowAnonymous()
@ApiTags('orders')
@Controller('organizations/:organizationSlug/orders')
export class OrdersController {
  constructor(
    private readonly orderCsvService: OrderCsvService,
    private readonly orderQrService: OrderQrService,
    private readonly ordersService: OrdersService,
    private readonly prepEstimateService: PrepEstimateService,
  ) {}

  @Post()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiHeader({
    description: '同一次結帳重試請帶同一把鍵，重送會回傳既有訂單',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '建立訂單' })
  async create(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: CreateOrderDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @Session() session: UserSession | null,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreateOrderResponseDto> {
    const qrSessionValue = req.cookies?.[ORDER_QR_SESSION_COOKIE] as
      string | undefined;

    const created = await this.ordersService.createOrder(
      organizationSlug,
      dto,
      session?.user.id || null,
      idempotencyKey,
      qrSessionValue,
      req.cookies as Record<string, unknown> | undefined,
    );

    const renewed = await this.orderQrService.renewSession(
      organizationSlug,
      qrSessionValue,
      dto.mode,
    );
    if (renewed) setOrderQrSessionCookie(res, renewed);

    return { ...created, accessToken: orderAccessToken(created.id) };
  }

  @Post('expected-points')
  @ApiOperation({ summary: '預估這張單登入會員可得的點數' })
  estimatePoints(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: ExpectedPointsDto,
    @Session() session: UserSession | null,
  ): Promise<ExpectedPointsResponseDto> {
    return this.ordersService.estimatePoints(
      organizationSlug,
      dto,
      session?.user.id || null,
    );
  }

  @Get()
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢訂單列表' })
  @ApiOkResponse({ type: AdminOrderListResponseDto })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: OrderPaginationQueryDto,
  ): Promise<AdminOrderListResponseDto> {
    return this.ordersService.listOrders(organizationSlug, query);
  }

  @Get('export.csv')
  @Roles({ order: ['export'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出訂單列表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportOrders(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: OrderExportQueryDto,
    @Session() session: UserSession,
  ): Promise<StreamableFile> {
    const csv = await this.orderCsvService.orders(
      organizationSlug,
      query,
      session.user,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="orders.csv"',
    });
  }

  @Get('board')
  @ApiOperation({ summary: '查詢顧客端取餐號碼牌（公開）' })
  findBoard(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<OrderBoardItemDto[]> {
    return this.ordersService.listPublicBoard(organizationSlug);
  }

  @Get('board/admin')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢後台訂單看板' })
  findAdminBoard(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<AdminOrderBoardColumnDto[]> {
    return this.ordersService.listAdminBoard(organizationSlug);
  }

  @Get('kitchen')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢廚房顯示的製作中訂單（依預約取餐或付款時間排序）',
  })
  @ApiOkResponse({ type: [KitchenOrderResponseDto] })
  findKitchenOrders(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: KitchenOrdersQueryDto,
  ): Promise<KitchenOrderResponseDto[]> {
    return this.ordersService.listKitchenOrders(organizationSlug, query);
  }

  @Get('kitchen/recent')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '查詢最近 15 分鐘內轉為可取餐、可叫回廚房的訂單（依轉為可取餐的時間由新到舊）',
  })
  @ApiOkResponse({ type: [KitchenOrderResponseDto] })
  findRecentKitchenOrders(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: KitchenOrdersQueryDto,
  ): Promise<KitchenOrderResponseDto[]> {
    return this.ordersService.listRecentKitchenOrders(organizationSlug, query);
  }

  @Get('prep-estimate')
  @ApiOperation({ summary: '查詢目前出餐約需幾分鐘（公開）' })
  findPrepEstimate(
    @Param('organizationSlug') organizationSlug: string,
    @Query() { leadMinutes }: PrepEstimateQueryDto,
  ): Promise<PrepEstimateResponseDto> {
    return this.prepEstimateService.findBySlug(organizationSlug, leadMinutes);
  }

  @Get('prep-times')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢各品項設定的備餐時間與近 14 天實際平均' })
  findPrepTimes(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<PrepTimeResponseDto[]> {
    return this.prepEstimateService.findPrepTimesBySlug(organizationSlug);
  }

  @Get(':orderId')
  @ApiOperation({ summary: '查詢訂單' })
  @ApiQuery({ name: 'accessToken', required: false, type: String })
  findOne(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Query('accessToken') accessToken: string | undefined,
    @Session() session: UserSession | null,
  ): Promise<OrderReceiptResponseDto> {
    return this.ordersService.getOrder(
      organizationSlug,
      orderId,
      session?.user ?? null,
      accessToken || null,
    );
  }

  @Patch(':orderId/customer')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit('order', { param: 'orderId' })
  @ApiOperation({ summary: '修改顧客資訊' })
  updateCustomer(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() dto: CreateOrderCustomerDto,
  ): Promise<OrderResponseDto> {
    return this.ordersService.updateOrderCustomer(
      organizationSlug,
      orderId,
      dto,
    );
  }

  @Patch(':orderId/items/:orderItemId/prepared')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit(
    {
      resource: 'order',
      idSource: { param: 'orderItemId' },
      via: { table: 'orderItem', ownerColumn: 'orderId' },
    },
    { resource: 'order', idSource: { param: 'orderId' } },
  )
  @ApiOperation({
    summary:
      '標記品項做好或取消標記（訂單製作中才可；最後一項做好時訂單自動轉為可取餐，可取餐時取消做好的品項會退回製作中）',
  })
  @ApiOkResponse({ type: OrderItemResponseDto })
  setItemPrepared(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Param('orderItemId') orderItemId: string,
    @Body() { prepared }: SetOrderItemPreparedDto,
  ): Promise<OrderItemResponseDto> {
    return this.ordersService.setOrderItemPrepared(
      organizationSlug,
      orderId,
      orderItemId,
      prepared,
    );
  }

  @Post(':orderId/items/:orderItemId/cup-received')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit({
    resource: 'order',
    idSource: { param: 'orderItemId' },
    via: { table: 'orderItem', ownerColumn: 'orderId' },
  })
  @ApiOperation({
    summary: '收到客人的自備杯，把這杯排進工作單（訂單製作中才可）',
  })
  @ApiCreatedResponse({ type: OrderItemResponseDto })
  receiveItemCup(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Param('orderItemId') orderItemId: string,
  ): Promise<OrderItemResponseDto> {
    return this.ordersService.receiveOrderItemCup(
      organizationSlug,
      orderId,
      orderItemId,
    );
  }

  @Patch('transitions/:toStatus')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'order', idSource: { body: 'orderIds' } },
    {
      resource: 'userCoupon',
      idSource: { column: 'orderId', body: 'orderIds' },
    },
  )
  @ApiOperation({
    summary:
      '變更訂單狀態，任一筆不可轉換則整批失敗（可用的目標見各訂單的 availableTransitions）',
  })
  applyTransitions(
    @Param('organizationSlug') organizationSlug: string,
    @Param('toStatus', new ParseEnumPipe(orderStatusEnum.enumValues))
    toStatus: OrderStatus,
    @Body() dto: ApplyTransitionsDto,
  ): Promise<AdminOrderResponseDto[]> {
    return this.ordersService.applyTransitions(
      organizationSlug,
      dto.orderIds,
      toStatus,
    );
  }
}
