import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';

import { and, eq } from 'drizzle-orm';

import { accessForbiddenError } from '../../common/utils/access-forbidden-error.js';
import { order } from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import { refund } from '../../db/schema/refunds.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import type { OrderReceiptResponseDto } from '../../orders/dto/order-response.dto.js';
import { isOrderCustomer } from '../../orders/order-access-token.js';
import {
  cancellableUntilOf,
  isSelfCancellable,
} from '../../orders/order-cancellation.js';
import { notFoundError } from '../../orders/order-errors.js';
import { isSameCustomer } from '../../orders/same-customer.js';
import { unpaidDeadlineOf } from '../../orders/payment-deadline.js';
import {
  type OrderViewer,
  OrdersService,
} from '../../orders/orders.service.js';

import {
  conflictError,
  type RefundErrorCode,
  serviceUnavailableError,
} from '../refund-errors.js';
import {
  findSelfRefundPausedUntil,
  PAUSE_AFTER_REFUNDS,
} from '../self-refunds.js';

import { EcpayOrderRefundService } from './ecpay-order-refund.service.js';
import { EcpayPreviousPaymentService } from './ecpay-previous-payment.service.js';
import { SelfRefundAlertService } from './self-refund-alert.service.js';

const CUSTOMER_ERROR_CODES: readonly unknown[] = [
  'autoCaptureInProgress',
  'cancelDeadlinePassed',
  'cardRefundUnavailable',
  'notCancellable',
  'selfCancelLimitReached',
] satisfies RefundErrorCode[];

class AlreadyCancelledError extends Error {}

const codeOf = (error: HttpException): unknown => {
  const response = error.getResponse();

  return typeof response === 'object' && 'code' in response
    ? response.code
    : undefined;
};

@Injectable()
export class EcpayOrderCancellationService {
  private readonly logger = new Logger(EcpayOrderCancellationService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayOrderRefundService: EcpayOrderRefundService,
    private readonly ecpayPreviousPaymentService: EcpayPreviousPaymentService,
    private readonly ordersService: OrdersService,
    private readonly selfRefundAlertService: SelfRefundAlertService,
  ) {}

  async cancel(
    organizationSlug: string,
    orderId: string,
    viewer: OrderViewer | null,
    accessToken: string | null,
    unpaidOnly = false,
  ): Promise<OrderReceiptResponseDto> {
    const [found] = await this.db
      .select({
        createdAt: order.createdAt,
        heldModifierStock: order.heldModifierStock,
        heldOfferStock: order.heldOfferStock,
        id: order.id,
        orderStatus: order.orderStatus,
        paymentMethod: order.paymentMethod,
        pickupTime: order.pickupTime,
        userId: order.userId,
      })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(eq(order.id, orderId), eq(organization.slug, organizationSlug)),
      );
    if (!found) throw notFoundError('orderNotFound');
    if (!isOrderCustomer(found, viewer, accessToken))
      throw accessForbiddenError();

    if (unpaidDeadlineOf(found)) await this.cancelUnpaid(orderId, unpaidOnly);
    else if (!unpaidOnly) await this.refund(organizationSlug, orderId, viewer);

    return this.ordersService.getOrder(
      organizationSlug,
      orderId,
      viewer,
      accessToken,
    );
  }

  private async cancelUnpaid(
    orderId: string,
    unpaidOnly: boolean,
  ): Promise<void> {
    const isPaid = await this.ecpayPreviousPaymentService
      .recoverPreviousPayment(orderId, { rethrow: unpaidOnly })
      .catch((error: unknown) => {
        this.logger.warn(`訂單 ${orderId} 查不到付款結果，先不取消`, error);

        throw serviceUnavailableError('paymentResultUnknown');
      });
    if (isPaid) return;

    await this.ordersService.cancelUnpaidOrder(orderId);
  }

  private async refund(
    organizationSlug: string,
    orderId: string,
    viewer: OrderViewer | null,
  ): Promise<void> {
    let reachesAlert = false;

    try {
      await this.ecpayOrderRefundService.refundOrder(
        organizationSlug,
        orderId,
        { reasonCode: 'customerSelfCancelled' },
        viewer?.id,
        async (tx) => {
          reachesAlert = await this.assertCancellable(tx, orderId);
        },
      );
    } catch (error) {
      this.rethrowUnlessCancelled(orderId, error);
    }

    if (reachesAlert) void this.selfRefundAlertService.alert('order');
  }

  private async assertCancellable(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
    orderId: string,
  ): Promise<boolean> {
    const refunds = await tx
      .select({ reasonCode: refund.reasonCode })
      .from(refund)
      .where(eq(refund.orderId, orderId));
    if (
      refunds.some(({ reasonCode }) => reasonCode === 'customerSelfCancelled')
    )
      throw new AlreadyCancelledError();

    const [found] = await tx.select().from(order).where(eq(order.id, orderId));
    if (refunds.length || !isSelfCancellable(found))
      throw conflictError('notCancellable');
    if (!cancellableUntilOf(found)) throw conflictError('cancelDeadlinePassed');
    if (Number(found.total) === 0) return false;

    const isAlertRefund = await this.selfRefundAlertService.isAlertRefund(
      tx,
      'order',
    );
    if (await findSelfRefundPausedUntil(tx, 'order', isSameCustomer(found)))
      throw conflictError('selfCancelLimitReached', {
        max: PAUSE_AFTER_REFUNDS,
      });

    return isAlertRefund;
  }

  private rethrowUnlessCancelled(orderId: string, error: unknown): void {
    if (error instanceof AlreadyCancelledError) return;
    if (!(error instanceof HttpException)) throw error;

    const code = codeOf(error);
    if (code === 'resultUnknown') return;
    if (CUSTOMER_ERROR_CODES.includes(code)) throw error;

    this.logger.error(`訂單 ${orderId} 由顧客取消時退款失敗`, error);

    throw serviceUnavailableError('cancelFailed');
  }
}
