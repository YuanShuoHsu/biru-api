import type { DeliveryPlatform } from '../db/schema/delivery-platforms.js';
import type { toInvoiceBuyer } from '../common/utils/invoices.js';

export interface DeliveryPlatformOrderOption {
  code: string;
  options: DeliveryPlatformOrderOption[];
  quantity: number;
  unitPrice: number;
}

export interface DeliveryPlatformOrderItem extends DeliveryPlatformOrderOption {
  name: string;
  note: string | null;
}

export interface DeliveryPlatformOrder {
  customerName: string;
  customerPhone: string | null;
  displayCode: string;
  externalOrderId: string;
  externalStoreId: string;
  invoice: Parameters<typeof toInvoiceBuyer>[0] & { email?: string | null };
  // 平台上已經成立的單不能再因售完拒絕，只能照單製作
  isAccepted: boolean;
  items: DeliveryPlatformOrderItem[];
  // 門市自己出的折扣；平台出的由平台補給門市，不從營收與發票扣
  merchantDiscount: number;
  note: string | null;
  pickupAt: Date | null;
  platform: DeliveryPlatform;
}

export type DeliveryOrderRejection = 'itemUnavailable' | 'invalidOrder';

export class DeliveryOrderRejectedError extends Error {
  constructor(
    readonly reason: DeliveryOrderRejection,
    message: string,
  ) {
    super(message);
  }
}
