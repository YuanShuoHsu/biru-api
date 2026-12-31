import {
  CheckBarcodeEcpayDto,
  CheckBarcodeEcpayResponseDto,
} from './dto/check-barcode-ecpay.dto.js';
import {
  CheckoutEcpayDto,
  CheckoutEcpayResponseDto,
} from './dto/checkout-ecpay.dto.js';
import {
  CreateEmbeddedPaymentEcpayDto,
  CreateEmbeddedPaymentEcpayResponseDto,
  CreateEmbeddedTokenEcpayDto,
  CreateEmbeddedTokenEcpayResponseDto,
  EmbeddedNotificationEcpayDto,
  EmbeddedResultEcpayDto,
} from './dto/embedded-ecpay.dto.js';
import { ReturnEcpayDto } from './dto/return-ecpay.dto.js';
import { SyncInvoiceWordSettingResultDto } from './dto/sync-invoice-word-setting-result.dto.js';

import type { Auth } from '../auth/index.js';
import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { badRequestError, conflictError } from '../orders/order-errors.js';
import { OrdersService, toOrderViewer } from '../orders/orders.service.js';

import { badRequestError as invoiceBadRequestError } from './invoice-errors.js';

import { EcpayBaseService } from './services/ecpay-base.service.js';
import { EcpayCallbackLogService } from './services/ecpay-callback-log.service.js';
import { EcpayCheckBarcodeService } from './services/ecpay-check-barcode.service.js';
import { EcpayEmbeddedService } from './services/ecpay-embedded.service.js';
import { EcpayInvoiceMerchantService } from './services/ecpay-invoice-merchant.service.js';
import { EcpayPaymentMerchantService } from './services/ecpay-payment-merchant.service.js';
import { EcpayPreviousPaymentService } from './services/ecpay-previous-payment.service.js';
import { EcpaySyncInvoiceWordSettingsService } from './services/ecpay-sync-invoice-word-settings.service.js';

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Redirect,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBody, ApiCreatedResponse, ApiOperation } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';

import { IN_STORE_ORDER_THROTTLE } from '../common/constants/throttle.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { EcpayRejectedError, fromEcpayDateTime } from './utils/ecpay.js';

interface VerifiedCallback {
  body: Record<string, string>;
  macValid: boolean;
}

const parseJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return undefined;

  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

@Controller('ecpay')
export class EcpayController {
  private readonly logger = new Logger(EcpayController.name);
  private readonly allowedOrigins: string[];
  private readonly fallbackUrl: string;

  constructor(
    private readonly ecpayBaseService: EcpayBaseService,
    private readonly ecpayCallbackLogService: EcpayCallbackLogService,
    private readonly ecpayCheckBarcodeService: EcpayCheckBarcodeService,
    private readonly ecpayEmbeddedService: EcpayEmbeddedService,
    private readonly ecpayPreviousPaymentService: EcpayPreviousPaymentService,
    private readonly ecpaySyncInvoiceWordSettingsService: EcpaySyncInvoiceWordSettingsService,
    private readonly ordersService: OrdersService,
    private readonly ecpayPaymentMerchantService: EcpayPaymentMerchantService,
    private readonly ecpayInvoiceMerchantService: EcpayInvoiceMerchantService,
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    configService: ConfigService,
  ) {
    this.fallbackUrl = configService.getOrThrow<string>('NEXT_URL');
    this.allowedOrigins = [
      this.fallbackUrl,
      configService.getOrThrow<string>('NEXT_ADMIN_URL'),
    ].map((url) => new URL(url).origin);
  }

  private isAllowedUrl(value: string): boolean {
    try {
      return this.allowedOrigins.includes(new URL(value).origin);
    } catch {
      return false;
    }
  }

  private async getReturnUrl(
    merchantTradeNo: string | undefined,
  ): Promise<string> {
    const returnUrl = merchantTradeNo
      ? await this.ordersService.findPaymentReturnUrl(merchantTradeNo)
      : null;

    return returnUrl && this.isAllowedUrl(returnUrl)
      ? returnUrl
      : this.fallbackUrl;
  }

  private assertReturnUrlAllowed(returnUrl: string | undefined): void {
    if (returnUrl && !this.isAllowedUrl(returnUrl))
      throw new BadRequestException({
        error: 'Bad Request',
        code: 'returnUrlNotAllowed',
        message:
          currentI18n()?.t('common.exceptions.returnUrlNotAllowed') ??
          'returnUrlNotAllowed',
      });
  }

  private async requestEmbedded<T>(
    merchantTradeNo: string,
    request: () => Promise<T>,
    onRejected?: () => Promise<void>,
  ): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof EcpayRejectedError)) throw error;

      this.logger.warn(
        `綠界站內付拒絕請求：${merchantTradeNo}（${error.message}）`,
      );

      await onRejected?.();

      throw badRequestError('paymentRejected');
    }
  }

  private async toEmbeddedCallback(
    notification: unknown,
  ): Promise<VerifiedCallback> {
    const { MerchantID, RpHeader, TransCode, TransMsg } = (
      typeof notification === 'object' && notification ? notification : {}
    ) as Record<string, unknown>;

    // 交易編號在密文裡，先以外層的特店編號解密，再核對付款嘗試記下的特店
    const credentials =
      typeof MerchantID === 'string'
        ? await this.ecpayPaymentMerchantService.find(MerchantID)
        : null;
    const result =
      credentials &&
      this.ecpayEmbeddedService.toPaymentResult(notification, credentials);

    if (
      result &&
      (await this.ordersService.isEmbeddedPaymentAttempt(
        result.MerchantTradeNo,
      )) &&
      (await this.ecpayPaymentMerchantService.forNotification({
        MerchantID,
        MerchantTradeNo: result.MerchantTradeNo,
      }))
    )
      return { body: result, macValid: true };

    return {
      body: Object.fromEntries(
        Object.entries({
          MerchantID,
          MerchantTradeNo: result?.MerchantTradeNo,
          RpHeader:
            RpHeader === undefined ? undefined : JSON.stringify(RpHeader),
          TransCode,
          TransMsg,
        })
          .filter(([, value]) => value !== undefined && value !== null)
          .map(([key, value]) => [key, String(value)]),
      ),
      macValid: false,
    };
  }

  private async toAioCallback(
    body: Record<string, string>,
  ): Promise<VerifiedCallback> {
    const credentials =
      await this.ecpayPaymentMerchantService.forNotification(body);

    return {
      body,
      macValid:
        !!credentials &&
        this.ecpayBaseService.isCheckMacValueValid(body, credentials),
    };
  }

  // 綠界在等回應，查證不能擋住通知
  private recheckHeldOrder(merchantTradeNo: string): void {
    void this.ordersService
      .findAttemptOrderId(merchantTradeNo)
      .then(async (orderId) => {
        if (orderId)
          await this.ecpayPreviousPaymentService.recoverPreviousPayment(
            orderId,
          );
      })
      .catch((error: unknown) =>
        this.logger.error(
          `付款失敗後查證其他付款失敗：${merchantTradeNo}`,
          error,
        ),
      );
  }

  private async handleCallback(
    endpoint: 'return' | 'result',
    verify: () => Promise<VerifiedCallback>,
  ): Promise<VerifiedCallback & { handled: boolean }> {
    let body: Record<string, string> = {};
    let macValid = false;
    let logId: string | undefined;

    const outcomeOf = (handled: boolean) => ({ body, handled, macValid });

    try {
      ({ body, macValid } = await verify());

      logId = await this.ecpayCallbackLogService.record({
        endpoint,
        macValid,
        merchantTradeNo: body.MerchantTradeNo,
        rawBody: body,
      });

      if (!macValid) {
        this.logger.warn(
          `綠界 ${endpoint} 通知驗簽失敗：${body.MerchantTradeNo ?? '(無交易編號)'}`,
        );

        return outcomeOf(true);
      }

      const outcome = await this.ordersService.recordPaymentResult(body);

      if (outcome === 'held') this.recheckHeldOrder(body.MerchantTradeNo);

      if (outcome === 'unmatched') {
        await this.ecpayCallbackLogService.markFailed(
          logId,
          '通知未對應到可認列的訂單',
        );

        return outcomeOf(false);
      }

      if (['handled', 'held', 'refundPending'].includes(outcome))
        await this.ecpayCallbackLogService.markHandled(logId);

      return outcomeOf(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `綠界 ${endpoint} 通知處理失敗：${body.MerchantTradeNo ?? '(無交易編號)'}`,
        error,
      );

      await (
        logId
          ? this.ecpayCallbackLogService.markFailed(logId, message)
          : this.ecpayCallbackLogService.record({
              endpoint,
              error: message,
              macValid,
              merchantTradeNo: body.MerchantTradeNo,
              rawBody: body,
            })
      ).catch(() => undefined);

      return outcomeOf(false);
    }
  }

  @Post()
  @AllowAnonymous()
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: CheckoutEcpayResponseDto })
  async checkout(
    @Body() dto: CheckoutEcpayDto,
    @Session() session: UserSession<Auth> | null,
  ) {
    const { accessToken, orderId, returnUrl, ...base } = dto;

    this.assertReturnUrlAllowed(returnUrl);

    if (
      !(await this.ordersService.canReadOrderById(
        orderId,
        toOrderViewer(session),
        accessToken ?? null,
      ))
    )
      throw accessForbiddenError();

    if (await this.ecpayPreviousPaymentService.recoverPreviousPayment(orderId))
      throw conflictError('orderAlreadyPaid');

    const { credentials, storeMerchantId } =
      await this.ecpayPaymentMerchantService.forOrder(orderId);
    const order = await this.ordersService.createPaymentAttempt(
      orderId,
      'aio',
      returnUrl ?? null,
      storeMerchantId,
    );

    return this.ecpayBaseService.aioCheckOutAll(
      order,
      base,
      !!returnUrl,
      credentials,
    );
  }

  @Post('embedded/token')
  @AllowAnonymous()
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: CreateEmbeddedTokenEcpayResponseDto })
  async createEmbeddedToken(
    @Body()
    { accessToken, orderId, returnUrl, TradeDesc }: CreateEmbeddedTokenEcpayDto,
    @Session() session: UserSession<Auth> | null,
  ): Promise<CreateEmbeddedTokenEcpayResponseDto> {
    this.assertReturnUrlAllowed(returnUrl);

    if (
      !(await this.ordersService.canReadOrderById(
        orderId,
        toOrderViewer(session),
        accessToken ?? null,
      ))
    )
      throw accessForbiddenError();

    if (await this.ecpayPreviousPaymentService.recoverPreviousPayment(orderId))
      throw conflictError('orderAlreadyPaid');

    const { credentials, storeMerchantId } =
      await this.ecpayPaymentMerchantService.forOrder(orderId);
    const order = await this.ordersService.createPaymentAttempt(
      orderId,
      'embedded',
      returnUrl ?? null,
      storeMerchantId,
    );

    const { Token, TokenExpireDate } = await this.requestEmbedded(
      order.merchantTradeNo,
      () =>
        this.ecpayEmbeddedService.getTokenbyTrade(
          order,
          TradeDesc,
          credentials,
        ),
    );

    return {
      expiresAt: fromEcpayDateTime(TokenExpireDate),
      merchantTradeNo: order.merchantTradeNo,
      serverType: this.ecpayEmbeddedService.serverType,
      token: Token,
    };
  }

  @Post('embedded/payment')
  @AllowAnonymous()
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: CreateEmbeddedPaymentEcpayResponseDto })
  async createEmbeddedPayment(
    @Body()
    { accessToken, merchantTradeNo, payToken }: CreateEmbeddedPaymentEcpayDto,
    @Session() session: UserSession<Auth> | null,
  ): Promise<CreateEmbeddedPaymentEcpayResponseDto> {
    const requestedAt = await this.ordersService.startEmbeddedPayment(
      merchantTradeNo,
      toOrderViewer(session),
      accessToken ?? null,
    );

    const { ThreeDInfo, TWQRlInfo, UnionPayInfo } = await this.requestEmbedded(
      merchantTradeNo,
      async () =>
        this.ecpayEmbeddedService.createPayment(
          payToken,
          merchantTradeNo,
          await this.ecpayPaymentMerchantService.forTrade(merchantTradeNo),
        ),
      () =>
        this.ordersService.releaseEmbeddedPaymentRequest(
          merchantTradeNo,
          requestedAt,
        ),
    );

    return {
      threeDUrl: ThreeDInfo?.ThreeDURL || null,
      twqr: TWQRlInfo?.QRcode
        ? { qrCode: TWQRlInfo.QRcode, redirectUrl: TWQRlInfo.RedirectURL }
        : null,
      unionPayUrl: UnionPayInfo?.UnionPayURL || null,
    };
  }

  @Post('check-barcode')
  @AllowAnonymous()
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: CheckBarcodeEcpayResponseDto })
  async checkBarcode(
    @Body() { barCode, organizationSlug }: CheckBarcodeEcpayDto,
  ): Promise<CheckBarcodeEcpayResponseDto> {
    const merchant = await this.ecpayInvoiceMerchantService.forStore(
      await getOrganizationIdBySlug(this.db, organizationSlug),
    );
    if (!merchant) throw invoiceBadRequestError('invoiceMerchantMissing');

    return {
      isExist: await this.ecpayCheckBarcodeService.checkBarcode(
        merchant.credentials,
        barCode,
      ),
    };
  }

  @Post('return')
  @AllowAnonymous()
  @HttpCode(200)
  @SkipThrottle()
  @ApiBody({ type: ReturnEcpayDto })
  async return(@Body() body: Record<string, string>) {
    const { handled, macValid } = await this.handleCallback('return', () =>
      this.toAioCallback(body),
    );

    return macValid && handled ? '1|OK' : '0|FAIL';
  }

  @Post('result')
  @AllowAnonymous()
  @SkipThrottle()
  @ApiBody({ type: ReturnEcpayDto })
  @Redirect()
  async result(@Body() body: Record<string, string>) {
    await this.handleCallback('result', () => this.toAioCallback(body));

    return {
      statusCode: 303,
      url: await this.getReturnUrl(body.MerchantTradeNo),
    };
  }

  // https://developers.ecpay.com.tw/9058/
  @Post('embedded/return')
  @AllowAnonymous()
  @HttpCode(200)
  @SkipThrottle()
  @ApiBody({ type: EmbeddedNotificationEcpayDto })
  async embeddedReturn(@Body() body: Record<string, unknown>) {
    const { handled, macValid } = await this.handleCallback('return', () =>
      this.toEmbeddedCallback(body),
    );

    return macValid && handled ? '1|OK' : '0|FAIL';
  }

  // https://developers.ecpay.com.tw/15076/
  @Post('embedded/result')
  @AllowAnonymous()
  @SkipThrottle()
  @ApiBody({ type: EmbeddedResultEcpayDto })
  @Redirect()
  async embeddedResult(@Body() body: Record<string, string>) {
    const { body: result, macValid } = await this.handleCallback('result', () =>
      this.toEmbeddedCallback(parseJson(body.ResultData)),
    );

    return {
      statusCode: 303,
      url: await this.getReturnUrl(
        macValid ? result.MerchantTradeNo : undefined,
      ),
    };
  }

  @Get('back/:merchantTradeNo')
  @AllowAnonymous()
  @SkipThrottle()
  @Redirect()
  async back(@Param('merchantTradeNo') merchantTradeNo: string) {
    return { statusCode: 303, url: await this.getReturnUrl(merchantTradeNo) };
  }

  @Post('sync-invoice-word-settings')
  @UseGuards(AdminGuard)
  @ApiCreatedResponse({ type: [SyncInvoiceWordSettingResultDto] })
  @ApiOperation({ summary: '以財政部配號同步綠界字軌（新增缺少的並啟用）' })
  syncInvoiceWordSettings(): Promise<SyncInvoiceWordSettingResultDto[]> {
    return this.ecpaySyncInvoiceWordSettingsService.sync();
  }
}
