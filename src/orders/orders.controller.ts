import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import { I18nLang } from 'nestjs-i18n';
import type { Auth } from '../auth/index.js';
import { canSignAsUser } from '../auth/login-method.js';
import { clientIp } from '../common/trusted-proxy.js';
import {
  IN_STORE_ORDER_THROTTLE,
  IN_STORE_READ_THROTTLE,
} from '../common/constants/throttle.js';
import { Audit } from '../common/decorators/audit.decorator.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { toLanguage } from '../common/utils/language.js';
import { orderStatusEnum, type OrderStatus } from '../db/schema/orders.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import {
  type PairedTablet,
  TabletsService,
} from '../tablets/tablets.service.js';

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
import { OrderQuoteDto, OrderQuoteResponseDto } from './dto/order-quote.dto.js';
import {
  KitchenOrderResponseDto,
  KitchenPreparationDto,
  KitchenPreparationResponseDto,
  KitchenOrdersQueryDto,
} from './dto/kitchen-orders.dto.js';
import { OrderBoardItemDto } from './dto/order-board-response.dto.js';
import {
  OrderExportQueryDto,
  OrderPaginationQueryDto,
} from './dto/order-pagination-query.dto.js';
import {
  PaymentAvailabilityQueryDto,
  PaymentAvailabilityResponseDto,
} from './dto/payment-availability.dto.js';
import { PrepEstimateQueryDto } from './dto/prep-estimate-query.dto.js';
import {
  PrepEstimateResponseDto,
  PrepTimeResponseDto,
} from './dto/prep-estimate-response.dto.js';
import {
  CreateOrderResponseDto,
  OrderReceiptResponseDto,
  OrderResponseDto,
} from './dto/order-response.dto.js';
import { TrialAccessResponseDto } from './dto/trial-access.dto.js';
import { orderAccessToken } from './order-access-token.js';
import { OrderCsvService } from './order-csv.service.js';
import { OrderDetailPrintService } from './order-detail-print.service.js';
import {
  ORDER_QR_SESSION_COOKIE,
  setOrderQrSessionCookie,
} from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { OrdersService, toOrderViewer } from './orders.service.js';
import { PrepEstimateService } from './prep-estimate.service.js';

@AllowAnonymous()
@ApiTags('orders')
@Controller('organizations/:organizationSlug/orders')
export class OrdersController {
  constructor(
    private readonly orderCsvService: OrderCsvService,
    private readonly orderDetailPrintService: OrderDetailPrintService,
    private readonly orderQrService: OrderQrService,
    private readonly ordersService: OrdersService,
    private readonly prepEstimateService: PrepEstimateService,
    private readonly tabletsService: TabletsService,
  ) {}

  @Post()
  @Throttle(IN_STORE_ORDER_THROTTLE)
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
    @I18nLang() lang: string,
    @Session() session: UserSession<Auth> | null,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreateOrderResponseDto> {
    const qrSessionValue = req.cookies?.[ORDER_QR_SESSION_COOKIE] as
      string | undefined;

    const tablet = await this.findTablet(req);
    const created = await this.ordersService.createOrder(
      organizationSlug,
      dto,
      tablet ? null : session?.user.id || null,
      toLanguage(lang),
      idempotencyKey,
      qrSessionValue,
      req.cookies as Record<string, unknown> | undefined,
      tablet,
      canSignAsUser(session) ? { ipAddress: clientIp(req) ?? null } : null,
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
  @ApiOperation({ summary: '預估這張單登入會員可得的貓罐頭' })
  async estimatePoints(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: ExpectedPointsDto,
    @Session() session: UserSession<Auth> | null,
    @Req() req: Request,
  ): Promise<ExpectedPointsResponseDto> {
    return this.ordersService.estimatePoints(
      organizationSlug,
      dto,
      (await this.findTablet(req)) ? null : session?.user.id || null,
    );
  }

  @Post('quote')
  @Throttle({ default: { limit: 300, ttl: minutes(1) } })
  @ApiOperation({ summary: '計算購物車金額，不建立訂單' })
  async quote(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: OrderQuoteDto,
    @Session() session: UserSession<Auth> | null,
    @Req() req: Request,
  ): Promise<OrderQuoteResponseDto> {
    const tablet = await this.findTablet(req);
    return this.ordersService.quote(
      organizationSlug,
      dto,
      tablet ? null : session?.user.id || null,
      tablet,
      canSignAsUser(session),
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
  @Throttle(IN_STORE_READ_THROTTLE)
  @ApiOperation({ summary: '查詢顧客端取餐號碼牌（公開）' })
  findBoard(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<OrderBoardItemDto[]> {
    return this.ordersService.listPublicBoard(organizationSlug);
  }

  @Get('board/admin')
  @Throttle(IN_STORE_READ_THROTTLE)
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢後台訂單看板' })
  findAdminBoard(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<AdminOrderBoardColumnDto[]> {
    return this.ordersService.listAdminBoard(organizationSlug);
  }

  @Get('kitchen')
  @Throttle(IN_STORE_READ_THROTTLE)
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢廚房顯示的已開始製作訂單（依開始製作時間排序）',
  })
  @ApiOkResponse({ type: [KitchenOrderResponseDto] })
  findKitchenOrders(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: KitchenOrdersQueryDto,
  ): Promise<KitchenOrderResponseDto[]> {
    return this.ordersService.listKitchenOrders(organizationSlug, query);
  }

  @Get('prep-estimate')
  @Throttle(IN_STORE_READ_THROTTLE)
  @ApiOperation({ summary: '查詢目前出餐約需幾分鐘（公開）' })
  findPrepEstimate(
    @Param('organizationSlug') organizationSlug: string,
    @Query() { leadMinutes }: PrepEstimateQueryDto,
  ): Promise<PrepEstimateResponseDto> {
    return this.prepEstimateService.findBySlug(organizationSlug, leadMinutes);
  }

  @Get('payment-methods')
  @ApiOperation({
    summary: '查詢各付款方式在這個裝置與點餐方式能否使用（公開）',
  })
  @ApiOkResponse({ type: [PaymentAvailabilityResponseDto] })
  async findPaymentMethods(
    @Param('organizationSlug') organizationSlug: string,
    @Query() { mode }: PaymentAvailabilityQueryDto,
    @Req() req: Request,
  ): Promise<PaymentAvailabilityResponseDto[]> {
    return this.ordersService.findPaymentMethods(organizationSlug, {
      isTablet: !!(await this.findTablet(req)),
      mode,
    });
  }

  @Get('trial-access')
  @ApiOperation({
    summary: '查詢這個帳號或平板能否在開幕前試點餐（公開）；已開幕為 false',
  })
  async findTrialAccess(
    @Param('organizationSlug') organizationSlug: string,
    @Session() session: UserSession<Auth> | null,
    @Req() req: Request,
  ): Promise<TrialAccessResponseDto> {
    const tablet = await this.findTablet(req);
    return this.ordersService.findTrialAccess(
      organizationSlug,
      tablet ? null : session?.user.id || null,
      tablet,
    );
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
  @Throttle(IN_STORE_READ_THROTTLE)
  @ApiOperation({ summary: '查詢訂單' })
  @ApiQuery({ name: 'accessToken', required: false, type: String })
  findOne(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Query('accessToken') accessToken: string | undefined,
    @Session() session: UserSession<Auth> | null,
  ): Promise<OrderReceiptResponseDto> {
    return this.ordersService.getOrder(
      organizationSlug,
      orderId,
      toOrderViewer(session),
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

  @Put(':orderId/preparation')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit('order', { param: 'orderId' })
  @ApiOperation({
    summary: '工作站按完成；每個工作站都完成時訂單變成可取餐',
  })
  prepare(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() { stationId }: KitchenPreparationDto,
  ): Promise<KitchenPreparationResponseDto> {
    return this.ordersService.prepareOrder(
      organizationSlug,
      orderId,
      stationId,
    );
  }

  @Delete(':orderId/preparation')
  @HttpCode(204)
  @Roles({ order: ['update'] }, 'organizationSlug')
  @Audit('order', { param: 'orderId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '復原工作站按的完成；訂單已可取餐時不能復原' })
  undoPreparation(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Query() { stationId }: KitchenPreparationDto,
  ): Promise<void> {
    return this.ordersService.undoPreparation(
      organizationSlug,
      orderId,
      stationId,
    );
  }

  @Post(':orderId/detail/print')
  @HttpCode(204)
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '列印給顧客的消費明細（送到發票印表機；付款後的訂單才可）',
  })
  printDetail(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
  ): Promise<void> {
    return this.orderDetailPrintService.enqueue(organizationSlug, orderId);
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

  private findTablet(req: Request): Promise<PairedTablet | null> {
    return this.tabletsService.findByCredential(
      req.cookies?.[TABLET_DEVICE_COOKIE],
    );
  }
}
