// https://developers.ecpay.com.tw/9040/
// https://developers.ecpay.com.tw/9053/
// https://developers.ecpay.com.tw/9103/

import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { firstValueFrom } from 'rxjs';

import { getEcpayMode } from '../ecpay.config.js';
import {
  ECPAY_PAYMENT_ROUTES,
  isEmbeddedPaymentMethod,
} from '../ecpay-payment-routes.js';

import type { EmbeddedServerType } from '../dto/embedded-ecpay.dto.js';
import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';
import { EcpayMode } from '../types/ecpay.types.js';

import {
  decodeUrlEncoded,
  decryptData,
  EcpayRejectedError,
  encryptData,
  toEcpayTradeDate,
  toEcpayTradeFields,
} from '../utils/ecpay.js';

import type { OrderResponseDto } from '../../orders/dto/order-response.dto.js';

import type { EcpayCredentials } from './ecpay-payment-merchant.service.js';

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const getEcpayEmbeddedApiUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://ecpg-stage.ecpay.com.tw/Merchant/'
    : 'https://ecpg.ecpay.com.tw/Merchant/';

const getEcpayEmbeddedCashierUrl = (mode: EcpayMode): string =>
  mode === 'Test'
    ? 'https://ecpayment-stage.ecpay.com.tw/1.0.0/Cashier/'
    : 'https://ecpayment.ecpay.com.tw/1.0.0/Cashier/';

// 站內付查無交易的代碼和全方位金流 QueryTradeInfo 的不同，文件沒有列
const EMBEDDED_TRADE_NOT_FOUND = 10000185;

const CONSUMER_EMAIL_PATTERN =
  /^[a-zA-Z\d._%+-]+@[a-zA-Z\d.-]+\.[a-zA-Z]{2,6}$/;
const CONSUMER_EMAIL_MAX_LENGTH = 100;
const CONSUMER_LOCAL_PHONE_PATTERN = /^0[89]\d{8}$/;
const CONSUMER_OVERSEAS_PHONE_PATTERN = /^\d{10,20}$/;

const toConsumerPhone = (telephone?: string | null): string | undefined => {
  const parsed = telephone
    ? parsePhoneNumberFromString(telephone, 'TW')
    : undefined;
  if (!parsed || parsed.ext) return undefined;

  const [phone, pattern] =
    parsed.country === 'TW'
      ? [`0${parsed.nationalNumber}`, CONSUMER_LOCAL_PHONE_PATTERN]
      : [parsed.number.slice(1), CONSUMER_OVERSEAS_PHONE_PATTERN];

  return pattern.test(phone) ? phone : undefined;
};

const toConsumerInfo = ({
  email,
  telephone,
}: OrderResponseDto['customer']): { Email?: string; Phone?: string } => {
  const phone = toConsumerPhone(telephone);

  return {
    ...(email &&
      email.length <= CONSUMER_EMAIL_MAX_LENGTH &&
      CONSUMER_EMAIL_PATTERN.test(email) && { Email: email }),
    ...(phone && { Phone: phone }),
  };
};

export const hasConsumerContact = (
  customer: OrderResponseDto['customer'],
): boolean => {
  const { Email, Phone } = toConsumerInfo(customer);

  return !!(Email || Phone);
};

interface EmbeddedEncryptedResponse {
  TransCode: number;
  TransMsg: string;
  Data: string;
}

interface EmbeddedResult {
  RtnCode: number;
  RtnMsg: string;
}

export interface EmbeddedTokenResult extends EmbeddedResult {
  Token: string;
  TokenExpireDate: string;
}

export interface EmbeddedPaymentResult extends EmbeddedResult {
  OrderInfo: { MerchantTradeNo: string; TradeNo?: string };
  ThreeDInfo?: { ThreeDURL: string };
  TWQRlInfo?: { QRcode: string; RedirectURL: string };
  UnionPayInfo?: { UnionPayURL: string };
}

interface EmbeddedPaymentNotice extends EmbeddedResult {
  MerchantID?: string;
  SimulatePaid?: number;
  OrderInfo?: {
    MerchantTradeNo?: string;
    TradeNo?: string;
    TradeAmt?: number;
    TradeDate?: string;
    PaymentType?: string;
    PaymentDate?: string;
    ChargeFee?: number;
    TradeStatus?: string;
  };
  CardInfo?: { Gwsr?: number; Card4No?: string };
  CustomField?: string;
}

export interface EmbeddedTradeQueryResult {
  MerchantTradeNo: string;
  PaymentDate: string;
  PaymentTypeChargeFee: string;
  TradeAmt: string;
  TradeNo: string;
  TradeStatus: string;
  [key: string]: string;
}

const toStringFields = (
  fields: Record<string, unknown>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)]),
  );

const toTradeFields = ({ CardInfo, OrderInfo }: EmbeddedPaymentNotice) =>
  toStringFields({
    MerchantTradeNo: OrderInfo?.MerchantTradeNo,
    PaymentDate: OrderInfo?.PaymentDate,
    PaymentType: OrderInfo?.PaymentType,
    // 2025/04/01 起 ChargeFee 已是交易手續費＋交易處理費的總額，再加 ProcessFee 會重複計算
    PaymentTypeChargeFee: OrderInfo?.ChargeFee,
    TradeAmt: OrderInfo?.TradeAmt,
    TradeDate: OrderInfo?.TradeDate,
    TradeNo: OrderInfo?.TradeNo,
    card4no: CardInfo?.Card4No,
    gwsr: CardInfo?.Gwsr,
  });

@Injectable()
export class EcpayEmbeddedService {
  readonly serverType: EmbeddedServerType;
  private readonly apiUrl: string;
  private readonly cashierUrl: string;
  private readonly returnUrl: string;
  private readonly orderResultUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.serverType = getEcpayMode(configService) === 'Test' ? 'Stage' : 'Prod';
    this.apiUrl = getEcpayEmbeddedApiUrl(getEcpayMode(configService));
    this.cashierUrl = getEcpayEmbeddedCashierUrl(getEcpayMode(configService));

    const baseReturnUrl = configService.getOrThrow<string>(
      'ECPAY_BASE_RETURN_URL',
    );
    this.returnUrl = new URL('./embedded/return', baseReturnUrl).toString();
    this.orderResultUrl = new URL(
      './embedded/result',
      baseReturnUrl,
    ).toString();
  }

  private async post<T extends EmbeddedResult>(
    path: string,
    data: Record<string, unknown>,
    { hashIv, hashKey, merchantId }: EcpayCredentials,
    baseUrl = this.apiUrl,
  ): Promise<T> {
    const {
      data: { Data, TransCode, TransMsg },
    } = await firstValueFrom(
      this.httpService.post<EmbeddedEncryptedResponse>(
        new URL(path, baseUrl).toString(),
        {
          MerchantID: merchantId,
          RqHeader: { Timestamp: Math.floor(Date.now() / 1000) },
          Data: encryptData(
            encodeURIComponent(
              JSON.stringify({ MerchantID: merchantId, ...data }),
            ),
            hashKey,
            hashIv,
          ),
        },
        // https://developers.ecpay.com.tw/9053/
        { headers: { 'Content-Type': 'application/json' }, timeout: 30_000 },
      ),
    );

    if (TransCode !== 1) throw new EcpayRejectedError(TransMsg);

    const parsed = JSON.parse(
      decodeUrlEncoded(decryptData(Data, hashKey, hashIv)),
    ) as T;

    if (parsed.RtnCode !== 1)
      throw new EcpayRejectedError(parsed.RtnMsg, parsed.RtnCode);

    return parsed;
  }

  async getTokenbyTrade(
    order: Pick<
      OrderResponseDto,
      'customer' | 'discount' | 'items' | 'paymentMethod'
    > & {
      confirmationNumber: string;
      merchantTradeNo: string;
    },
    tradeDesc: string,
    credentials: EcpayCredentials,
  ): Promise<EmbeddedTokenResult> {
    const { paymentMethod } = order;
    if (!isEmbeddedPaymentMethod(paymentMethod))
      throw new Error(`${paymentMethod} is not an embedded payment method`);

    const { choosePaymentList } = ECPAY_PAYMENT_ROUTES[paymentMethod];
    const resultUrl = { OrderResultURL: this.orderResultUrl };

    if (!hasConsumerContact(order.customer))
      throw new Error('embedded checkout needs a customer email or phone');

    return this.post<EmbeddedTokenResult>(
      'GetTokenbyTrade',
      {
        RememberCard: 0,
        PaymentUIType: 2,
        ChoosePaymentList: choosePaymentList,
        OrderInfo: {
          MerchantTradeDate: toEcpayTradeDate(),
          MerchantTradeNo: order.merchantTradeNo,
          ReturnURL: this.returnUrl,
          ...toEcpayTradeFields(order, tradeDesc),
        },
        ...(paymentMethod === 'Credit' && { CardInfo: resultUrl }),
        ...(paymentMethod === 'TWQR' && { EPaymentInfo: resultUrl }),
        ConsumerInfo: toConsumerInfo(order.customer),
        CustomField: order.confirmationNumber,
      },
      credentials,
    );
  }

  // https://developers.ecpay.com.tw/9058/
  // https://developers.ecpay.com.tw/15076/
  toPaymentResult(
    notification: unknown,
    { hashIv, hashKey, merchantId }: EcpayCredentials,
  ): Record<string, string> | null {
    if (typeof notification !== 'object' || notification === null) return null;

    const { Data, MerchantID, TransCode } = notification as Record<
      string,
      unknown
    >;
    if (
      MerchantID !== merchantId ||
      Number(TransCode) !== 1 ||
      typeof Data !== 'string'
    )
      return null;

    let notice: EmbeddedPaymentNotice;
    try {
      notice = JSON.parse(
        decodeUrlEncoded(decryptData(Data, hashKey, hashIv)),
      ) as EmbeddedPaymentNotice;
    } catch {
      return null;
    }

    if (notice.MerchantID !== merchantId || !notice.OrderInfo?.MerchantTradeNo)
      return null;

    return {
      ...toTradeFields(notice),
      ...toStringFields({
        CustomField: notice.CustomField,
        RtnCode: notice.RtnCode,
        RtnMsg: notice.RtnMsg,
        SimulatePaid: notice.SimulatePaid,
      }),
    };
  }

  // https://developers.ecpay.com.tw/9083/
  async queryTrade(
    merchantTradeNo: string,
    credentials: EcpayCredentials,
  ): Promise<EmbeddedTradeQueryResult> {
    const unpaid = {
      MerchantTradeNo: merchantTradeNo,
      PaymentDate: '',
      PaymentTypeChargeFee: '',
      TradeAmt: '',
      TradeNo: '',
    };

    let result: EmbeddedPaymentNotice;
    try {
      result = await this.post<EmbeddedPaymentNotice>(
        'QueryTrade',
        { MerchantTradeNo: merchantTradeNo },
        credentials,
        this.cashierUrl,
      );
    } catch (error) {
      if (
        error instanceof EcpayRejectedError &&
        error.code === EMBEDDED_TRADE_NOT_FOUND
      )
        return { ...unpaid, TradeStatus: ECPAY_TRADE_STATUS.NotFound };

      throw error;
    }

    const tradeStatus = result.OrderInfo?.TradeStatus;
    if (tradeStatus === undefined)
      throw new Error(
        `Unexpected embedded query trade response for ${merchantTradeNo}`,
      );

    return {
      ...unpaid,
      ...toTradeFields(result),
      MerchantTradeNo: merchantTradeNo,
      TradeStatus: String(tradeStatus),
    };
  }

  createPayment(
    payToken: string,
    merchantTradeNo: string,
    credentials: EcpayCredentials,
  ): Promise<EmbeddedPaymentResult> {
    return this.post<EmbeddedPaymentResult>(
      'CreatePayment',
      {
        PayToken: payToken,
        MerchantTradeNo: merchantTradeNo,
      },
      credentials,
    );
  }
}
