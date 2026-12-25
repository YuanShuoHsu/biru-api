import { randomUUID } from 'crypto';

import { and, desc, eq } from 'drizzle-orm';
import type { EcpayCallbackEndpoint } from '../../db/schema/ecpay-callback-logs.js';
import { ecpayCallbackLog } from '../../db/schema/ecpay-callback-logs.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import { order } from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';

import { Inject, Injectable } from '@nestjs/common';

import { notFoundError } from '../../orders/order-errors.js';

import type { OrderPaymentNotificationDto } from '../dto/order-payment-notification.dto.js';

const MASKED_FIELDS = ['card4no', 'card6no', 'auth_code'];

const UNTRUSTED_FIELDS = [
  'MerchantID',
  'MerchantTradeNo',
  'RpHeader',
  'RtnCode',
  'TradeNo',
  'TransCode',
  'TransMsg',
];
const UNTRUSTED_VALUE_MAX_LENGTH = 64;

export interface CallbackLogEntry {
  endpoint: EcpayCallbackEndpoint;
  error?: string;
  macValid: boolean;
  merchantTradeNo?: string;
  rawBody: Record<string, string>;
}

const isTrusted = ({ endpoint, macValid }: CallbackLogEntry): boolean =>
  endpoint === 'query' || macValid;

const sanitize = (entry: CallbackLogEntry): Record<string, string> => {
  const { rawBody } = entry;

  if (!isTrusted(entry))
    return Object.fromEntries(
      UNTRUSTED_FIELDS.filter((key) => rawBody[key] !== undefined).map(
        (key) => [
          key,
          String(rawBody[key]).slice(0, UNTRUSTED_VALUE_MAX_LENGTH),
        ],
      ),
    );

  return Object.fromEntries(
    Object.entries(rawBody).map(([key, value]) => [
      key,
      MASKED_FIELDS.includes(key) ? '*'.repeat(String(value).length) : value,
    ]),
  );
};

@Injectable()
export class EcpayCallbackLogService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async record(entry: CallbackLogEntry): Promise<string> {
    const [{ id }] = await this.db
      .insert(ecpayCallbackLog)
      .values({
        id: randomUUID(),
        endpoint: entry.endpoint,
        error: entry.error,
        macValid: entry.macValid,
        merchantTradeNo: entry.merchantTradeNo,
        rawBody: sanitize(entry),
      })
      .returning({ id: ecpayCallbackLog.id });

    return id;
  }

  async markFailed(id: string, error: string): Promise<void> {
    await this.db
      .update(ecpayCallbackLog)
      .set({ error })
      .where(eq(ecpayCallbackLog.id, id));
  }

  async markHandled(id: string): Promise<void> {
    await this.db
      .update(ecpayCallbackLog)
      .set({ handled: true })
      .where(eq(ecpayCallbackLog.id, id));
  }

  async findByOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<OrderPaymentNotificationDto[]> {
    const [found] = await this.db
      .select({ id: order.id })
      .from(order)
      .innerJoin(organization, eq(order.sellerId, organization.id))
      .where(
        and(eq(order.id, orderId), eq(organization.slug, organizationSlug)),
      );

    if (!found) throw notFoundError('orderNotFound');

    return (
      this.db
        .select({
          id: ecpayCallbackLog.id,
          createdAt: ecpayCallbackLog.createdAt,
          endpoint: ecpayCallbackLog.endpoint,
          error: ecpayCallbackLog.error,
          handled: ecpayCallbackLog.handled,
          macValid: ecpayCallbackLog.macValid,
          refundError: ecpayPaymentAttempt.refundError,
          refundOperatorEmail: user.email,
          refundOperatorName: user.name,
          refundStatus: ecpayPaymentAttempt.refundStatus,
          refundedAt: ecpayPaymentAttempt.refundedAt,
        })
        .from(ecpayCallbackLog)
        // 驗簽失敗的通知不能濾掉：「通知有進來但驗簽沒過」正是金鑰設錯時唯一的線索，
        // 而 merchantTradeNo 是每張訂單獨有的隨機碼，亂打的請求對不上任何訂單
        .innerJoin(
          ecpayPaymentAttempt,
          eq(
            ecpayPaymentAttempt.merchantTradeNo,
            ecpayCallbackLog.merchantTradeNo,
          ),
        )
        .leftJoin(user, eq(user.id, ecpayPaymentAttempt.refundOperatorId))
        .where(eq(ecpayPaymentAttempt.orderId, found.id))
        .orderBy(desc(ecpayCallbackLog.createdAt))
    );
  }
}
