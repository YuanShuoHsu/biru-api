// https://integration.foodpanda.com/en/documentation/
import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { DeliveryHours } from './delivery-hours.js';
import type { DeliveryMenu, FlatDeliveryMenu } from './delivery-menu.js';
import {
  DeliveryOrderRejectedError,
  type DeliveryPlatformOrder,
  type DeliveryPlatformOrderOption,
} from './delivery-platform-order.js';
import { toFoodpandaCatalog } from './foodpanda-catalog.js';
import { toPlatformInvoice } from './platform-invoice.js';
import { requestPlatform } from './request-platform.js';

const NAME = 'foodpanda';

const TOKEN_RENEW_BEFORE_MS = 60 * 1000;

interface FoodpandaTopping {
  children?: FoodpandaTopping[] | null;
  price?: string | null;
  quantity?: number;
  remoteCode?: string | null;
}

export interface FoodpandaOrder {
  code: string;
  comments?: { customerComment?: string | null } | null;
  corporateTaxId?: string | null;
  customer?: {
    firstName?: string | null;
    lastName?: string | null;
    mobilePhone?: string | null;
  } | null;
  delivery?: { riderPickupTime?: string | null } | null;
  discounts?:
    | {
        sponsorships?: { amount: number | string; sponsor: string }[] | null;
      }[]
    | null;
  invoicingInformation?: {
    carrierType?: string | null;
    carrierValue?: string | null;
  } | null;
  pickup?: { pickupTime?: string | null } | null;
  products: {
    comment?: string | null;
    name: string;
    quantity: string;
    remoteCode?: string | null;
    selectedToppings?: FoodpandaTopping[] | null;
    unitPrice?: string | null;
  }[];
  shortCode?: string | null;
  test?: boolean;
  token: string;
}

const invalidOrder = (message: string) =>
  new DeliveryOrderRejectedError('invalidOrder', message);

const toAmount = (value: number | string | null | undefined): number => {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) throw invalidOrder(`金額不正確：${value}`);
  return amount;
};

const toOption = ({
  children,
  price,
  quantity = 1,
  remoteCode,
}: FoodpandaTopping): DeliveryPlatformOrderOption => {
  if (!remoteCode) throw invalidOrder('選項沒有代碼');

  return {
    code: remoteCode,
    options: (children ?? []).map(toOption),
    quantity,
    unitPrice: toAmount(price),
  };
};

const toInvoice = ({
  corporateTaxId,
  invoicingInformation,
}: FoodpandaOrder) => {
  const { carrierType, carrierValue } = invoicingInformation ?? {};
  const valueOf = (type: string) =>
    carrierType === type ? carrierValue : undefined;

  return toPlatformInvoice({
    businessNumber: valueOf('business') || corporateTaxId,
    certificate: valueOf('npc_barcode'),
    donateCode: valueOf('donation'),
    mobileBarcode: valueOf('mobile_barcode'),
  });
};

export const toFoodpandaDeliveryOrder = (
  externalStoreId: string,
  found: FoodpandaOrder,
): DeliveryPlatformOrder => {
  const { comments, customer, delivery, discounts, pickup, products } = found;
  const pickupAt = delivery?.riderPickupTime ?? pickup?.pickupTime;

  return {
    customerName:
      [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') ||
      'foodpanda',
    customerPhone: customer?.mobilePhone || null,
    displayCode: found.shortCode || found.code,
    externalOrderId: found.token,
    externalStoreId,
    invoice: toInvoice(found),
    // 店員已在 foodpanda 平板上接單，POS 才會收到
    isAccepted: true,
    items: products.map((product) => {
      const quantity = Number(product.quantity);
      if (!product.remoteCode || !Number.isInteger(quantity) || quantity < 1)
        throw invalidOrder(`品項沒有代碼或數量不正確：${product.name}`);

      return {
        code: product.remoteCode,
        name: product.name,
        note: product.comment || null,
        options: (product.selectedToppings ?? []).map(toOption),
        quantity,
        unitPrice: toAmount(product.unitPrice),
      };
    }),
    merchantDiscount: (discounts ?? [])
      .flatMap(({ sponsorships }) => sponsorships ?? [])
      .filter(({ sponsor }) => sponsor === 'VENDOR')
      .reduce((sum, { amount }) => sum + Math.abs(toAmount(amount)), 0),
    note: comments?.customerComment || null,
    pickupAt: pickupAt ? new Date(pickupAt) : null,
    platform: 'Foodpanda',
  };
};

@Injectable()
export class FoodpandaService {
  private readonly apiUrl: string;
  private readonly chainCode: string;
  private readonly password: string;
  private readonly username: string;
  private readonly webhookSecret: string;
  private token: { expiresAt: number; value: string } | null = null;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.apiUrl = (configService.get('FOODPANDA_API_URL') ?? '').replace(
      /\/+$/,
      '',
    );
    this.chainCode = configService.get('FOODPANDA_CHAIN_CODE') ?? '';
    this.password = configService.get('FOODPANDA_PASSWORD') ?? '';
    this.username = configService.get('FOODPANDA_USERNAME') ?? '';
    this.webhookSecret = configService.get('FOODPANDA_WEBHOOK_SECRET') ?? '';
  }

  get isAvailable(): boolean {
    return !!(
      this.apiUrl &&
      this.chainCode &&
      this.password &&
      this.username &&
      this.webhookSecret
    );
  }

  // foodpanda 以共用密鑰簽 HS512 的 JWT，並要求檢查 service: middleware
  verifyAuthorization(authorization: string | undefined): boolean {
    const [header, payload, signature] =
      /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i
        .exec(authorization ?? '')
        ?.slice(1) ?? [];
    if (!this.isAvailable || !signature) return false;

    const expected = createHmac('sha512', this.webhookSecret)
      .update(`${header}.${payload}`)
      .digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return false;

    try {
      const decode = (part: string): Record<string, unknown> =>
        JSON.parse(Buffer.from(part, 'base64url').toString());
      const { exp, service } = decode(payload);

      return (
        decode(header).alg === 'HS512' &&
        service === 'middleware' &&
        (exp === undefined ||
          (typeof exp === 'number' && exp * 1000 > Date.now()))
      );
    } catch {
      return false;
    }
  }

  async markReady(externalOrderId: string): Promise<void> {
    await requestPlatform(
      NAME,
      this.httpService.post(
        `${this.apiUrl}/v2/orders/${encodeURIComponent(externalOrderId)}/preparation-completed`,
        null,
        { headers: await this.headers() },
      ),
    );
  }

  // 整份覆蓋，由平台稍後處理：售完要等匯入後另外送，所以回傳空的
  async uploadMenu(
    externalStoreId: string,
    menu: DeliveryMenu,
    hours: DeliveryHours,
  ): Promise<string[]> {
    await requestPlatform(
      NAME,
      this.httpService.put(
        `${this.chainUrl()}/catalog`,
        {
          catalog: toFoodpandaCatalog(menu, hours),
          vendors: [externalStoreId],
        },
        { headers: await this.headers() },
      ),
    );

    return [];
  }

  async setAvailability(
    externalStoreId: string,
    codes: string[],
    isAvailable: boolean,
    { items }: FlatDeliveryMenu,
  ): Promise<void> {
    if (!codes.length) return;

    const headers = await this.headers();
    for (const [type, typed] of [
      ['ITEM', codes.filter((code) => items.has(code))],
      ['TOPPING', codes.filter((code) => !items.has(code))],
    ] as const)
      if (typed.length)
        await requestPlatform(
          NAME,
          this.httpService.put(
            `${this.chainUrl()}/vendors/${encodeURIComponent(externalStoreId)}/catalog/items/availability`,
            { isAvailable, items: typed, type },
            { headers },
          ),
        );
  }

  private chainUrl(): string {
    return `${this.apiUrl}/v2/chains/${encodeURIComponent(this.chainCode)}`;
  }

  private async headers(): Promise<{ Authorization: string }> {
    if (!this.token || this.token.expiresAt < Date.now()) {
      const data = await requestPlatform(
        NAME,
        this.httpService.post<{ access_token: string; expires_in: number }>(
          `${this.apiUrl}/v2/login`,
          new URLSearchParams({
            grant_type: 'client_credentials',
            password: this.password,
            username: this.username,
          }),
        ),
      );
      this.token = {
        expiresAt: Date.now() + data.expires_in * 1000 - TOKEN_RENEW_BEFORE_MS,
        value: data.access_token,
      };
    }

    return { Authorization: `Bearer ${this.token.value}` };
  }
}
