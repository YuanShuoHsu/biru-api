// https://developer.uber.com/docs/eats/references/api/order_suite
import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { DeliveryHours } from './delivery-hours.js';
import {
  type DeliveryMenu,
  flattenDeliveryMenu,
  unavailableCodesOf,
} from './delivery-menu.js';
import {
  DeliveryOrderRejectedError,
  type DeliveryOrderRejection,
  type DeliveryPlatformOrder,
  type DeliveryPlatformOrderItem,
  type DeliveryPlatformOrderOption,
} from './delivery-platform-order.js';
import { toPlatformInvoice } from './platform-invoice.js';
import { requestPlatform } from './request-platform.js';
import {
  toUberHolidayHours,
  toUberMenu,
  toUberSuspension,
} from './uber-eats-menu.js';

const NAME = 'Uber Eats';

// https://developer.uber.com/docs/eats/guides/sandbox
const HOSTS = {
  Production: { api: 'https://api.uber.com', auth: 'https://auth.uber.com' },
  Test: {
    api: 'https://test-api.uber.com',
    auth: 'https://sandbox-login.uber.com',
  },
} as const;

const TOKEN_RENEW_BEFORE_MS = 60 * 60 * 1000;

const E5 = 100_000;

const DENY_REASONS: Record<
  DeliveryOrderRejection,
  { info: string; type: string }
> = {
  invalidOrder: {
    info: 'Items do not match the menu',
    type: 'ORDER_VALIDATION',
  },
  itemUnavailable: { info: 'Item is unavailable', type: 'ITEM_ISSUE' },
};

interface UberMoney {
  gross?: { amount_e5?: number | null } | null;
}

interface UberSelectedItem {
  cart_item_id?: string;
  external_data?: string | null;
  id: string;
  quantity?: { amount?: number };
  selected_modifier_groups?: { selected_items?: UberSelectedItem[] }[] | null;
}

interface UberCartItem extends UberSelectedItem {
  customer_request?: { special_instructions?: string | null } | null;
  title: string;
}

export interface UberOrder {
  carts?: { items?: UberCartItem[] }[];
  customers?: {
    contact?: { phone?: { number?: string } | null } | null;
    is_primary_customer?: boolean;
    name?: { display_name?: string };
    tax_profiles?:
      | {
          email?: string | null;
          legal_entity_name?: string | null;
          tax_id?: string | null;
          tax_profile_metadata?: {
            digital_certificate_code?: string | null;
            donation_code?: string | null;
            mobile_barcode?: string | null;
          } | null;
        }[]
      | null;
  }[];
  deliveries?: { estimated_pick_up_time?: string | null }[];
  display_id: string;
  id: string;
  payment?: {
    payment_detail?: {
      item_charges?: {
        price_breakdown?: { cart_item_id: string; total?: UberMoney }[];
      };
      promotions?: {
        details?: {
          promo_funding_splits?: {
            amount_paid?: UberMoney;
            funding_source?: string;
          }[];
        }[];
      } | null;
    };
  };
  store: { id: string };
  store_instructions?: string | null;
}

const amountOf = (money: UberMoney | undefined): number =>
  Math.abs(money?.gross?.amount_e5 ?? 0) / E5;

const toDate = (value: string | null | undefined): Date | null => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
};

export const toUberDeliveryOrder = (
  found: UberOrder,
): DeliveryPlatformOrder => {
  const { item_charges: charges, promotions } =
    found.payment?.payment_detail ?? {};
  const totals = new Map<string, number>();
  for (const { cart_item_id: id, total } of charges?.price_breakdown ?? [])
    totals.set(id, (totals.get(id) ?? 0) + amountOf(total));

  const toOption = (
    item: UberSelectedItem,
    servings: number,
  ): DeliveryPlatformOrderOption => ({
    code: item.external_data || item.id,
    options: (item.selected_modifier_groups ?? []).flatMap(
      ({ selected_items: selected }) =>
        (selected ?? []).map((option) => toOption(option, servings)),
    ),
    quantity: item.quantity?.amount ?? 1,
    unitPrice: (totals.get(item.cart_item_id ?? '') ?? 0) / servings,
  });
  const toItem = (item: UberCartItem): DeliveryPlatformOrderItem => {
    if (!item.cart_item_id || !totals.has(item.cart_item_id))
      throw new DeliveryOrderRejectedError(
        'invalidOrder',
        `品項沒有金額：${item.title}`,
      );
    const quantity = item.quantity?.amount ?? 1;

    return {
      ...toOption(item, quantity),
      name: item.title,
      note: item.customer_request?.special_instructions || null,
    };
  };

  const customer =
    found.customers?.find(({ is_primary_customer: isPrimary }) => isPrimary) ??
    found.customers?.[0];
  const profile = customer?.tax_profiles?.[0];
  const metadata = profile?.tax_profile_metadata;

  return {
    customerName: customer?.name?.display_name || 'Uber Eats',
    customerPhone: customer?.contact?.phone?.number || null,
    displayCode: found.display_id,
    externalOrderId: found.id,
    externalStoreId: found.store.id,
    invoice: toPlatformInvoice({
      businessName: profile?.legal_entity_name,
      businessNumber: profile?.tax_id,
      certificate: metadata?.digital_certificate_code,
      donateCode: metadata?.donation_code,
      email: profile?.email,
      mobileBarcode: metadata?.mobile_barcode,
    }),
    isAccepted: false,
    items: (found.carts ?? []).flatMap(({ items }) =>
      (items ?? []).map(toItem),
    ),
    // 官方文件沒有列出 funding_source 的值，不認得的一律視為平台出資並在測試環境確認
    merchantDiscount: (promotions?.details ?? [])
      .flatMap(({ promo_funding_splits: splits }) => splits ?? [])
      .filter(({ funding_source: source }) =>
        /merchant|restaurant|store/i.test(source ?? ''),
      )
      .reduce((sum, { amount_paid: paid }) => sum + amountOf(paid), 0),
    note: found.store_instructions || null,
    pickupAt: toDate(found.deliveries?.[0]?.estimated_pick_up_time),
    platform: 'UberEats',
  };
};

@Injectable()
export class UberEatsService {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly hosts: (typeof HOSTS)[keyof typeof HOSTS];
  private token: { expiresAt: number; value: string } | null = null;

  constructor(
    configService: ConfigService,
    private readonly httpService: HttpService,
  ) {
    this.clientId = configService.get('UBER_EATS_CLIENT_ID') ?? '';
    this.clientSecret = configService.get('UBER_EATS_CLIENT_SECRET') ?? '';
    this.hosts =
      configService.get('UBER_EATS_OPERATION_MODE') === 'Production'
        ? HOSTS.Production
        : HOSTS.Test;
  }

  get isAvailable(): boolean {
    return !!(this.clientId && this.clientSecret);
  }

  // https://developer.uber.com/docs/eats/guides/webhooks
  verifySignature(rawBody: Buffer | undefined, signature: unknown): boolean {
    if (!this.isAvailable || !rawBody || typeof signature !== 'string')
      return false;

    const expected = createHmac('sha256', this.clientSecret)
      .update(rawBody)
      .digest();
    const actual = Buffer.from(signature, 'hex');

    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  async findOrder(externalOrderId: string): Promise<DeliveryPlatformOrder> {
    const data = await requestPlatform(
      NAME,
      this.httpService.get<{ order: UberOrder }>(
        this.orderUrl(externalOrderId),
        {
          headers: await this.headers(),
          params: { expand: 'carts,deliveries,payment' },
        },
      ),
    );

    return toUberDeliveryOrder(data.order);
  }

  async accept(
    externalOrderId: string,
    { orderId, readyAt }: { orderId: string; readyAt: Date | null },
  ): Promise<void> {
    await this.post(externalOrderId, 'accept', {
      external_reference_id: orderId,
      ...(readyAt && { ready_for_pickup_time: readyAt.toISOString() }),
    });
  }

  async deny(
    externalOrderId: string,
    reason: DeliveryOrderRejection,
  ): Promise<void> {
    await this.post(externalOrderId, 'deny', {
      deny_reason: DENY_REASONS[reason],
    });
  }

  async markReady(externalOrderId: string): Promise<void> {
    await this.post(externalOrderId, 'ready', {});
  }

  // 整份覆蓋平台上的菜單與特殊營業日；回傳平台已知的售完代碼
  async uploadMenu(
    externalStoreId: string,
    menu: DeliveryMenu,
    hours: DeliveryHours,
  ): Promise<string[]> {
    const headers = await this.headers();
    await requestPlatform(
      NAME,
      this.httpService.put(
        `${this.hosts.api}/v2/eats/stores/${encodeURIComponent(externalStoreId)}/menus`,
        toUberMenu(menu, hours),
        { headers },
      ),
    );
    await requestPlatform(
      NAME,
      this.httpService.post(
        `${this.hosts.api}/v1/eats/stores/${encodeURIComponent(externalStoreId)}/holiday-hours`,
        toUberHolidayHours(hours),
        { headers },
      ),
    );

    return unavailableCodesOf(flattenDeliveryMenu(menu));
  }

  // https://developer.uber.com/docs/eats/references/api/v2/post-eats-stores-storeid-menus-items-itemid
  async setAvailability(
    externalStoreId: string,
    codes: string[],
    isAvailable: boolean,
  ): Promise<void> {
    if (!codes.length) return;

    const headers = await this.headers();
    for (const code of codes)
      await requestPlatform(
        NAME,
        this.httpService.post(
          `${this.hosts.api}/v2/eats/stores/${encodeURIComponent(externalStoreId)}/menus/items/${encodeURIComponent(code)}`,
          { suspension_info: toUberSuspension(isAvailable) },
          { headers },
        ),
      );
  }

  private orderUrl(externalOrderId: string): string {
    return `${this.hosts.api}/v1/delivery/order/${encodeURIComponent(externalOrderId)}`;
  }

  private async post(
    externalOrderId: string,
    action: 'accept' | 'deny' | 'ready',
    body: object,
  ): Promise<void> {
    await requestPlatform(
      NAME,
      this.httpService.post(
        `${this.orderUrl(externalOrderId)}/${action}`,
        body,
        { headers: await this.headers() },
      ),
    );
  }

  // https://developer.uber.com/docs/eats/guides/authentication
  private async headers(): Promise<{ Authorization: string }> {
    if (!this.token || this.token.expiresAt < Date.now()) {
      const data = await requestPlatform(
        NAME,
        this.httpService.post<{ access_token: string; expires_in: number }>(
          `${this.hosts.auth}/oauth/v2/token`,
          new URLSearchParams({
            client_id: this.clientId,
            client_secret: this.clientSecret,
            grant_type: 'client_credentials',
            scope: 'eats.order eats.store eats.store.orders.read',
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
