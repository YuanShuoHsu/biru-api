import { randomUUID } from 'crypto';

import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';

import type { AllowanceInvoiceEcpayItemDto } from '../dto/allowance-invoice-ecpay.dto.js';
import {
  type DoActionEcpayResponseDto,
  ECPAY_DO_ACTION,
} from '../dto/do-action-ecpay.dto.js';
import type {
  CreateOrderRefundDto,
  OrderRefundDto,
  OrderRefundPreviewDto,
  PreviewOrderRefundDto,
} from '../dto/order-refund.dto.js';
import type { QueryCreditDetailEcpayValueDto } from '../dto/query-credit-detail-ecpay.dto.js';

import {
  EcpayRejectedError,
  fromEcpayDateTime,
  ITEM_WORD,
  QUERY_INTERVAL_MS,
  sleep,
  toGetIssueQuery,
  toInvoiceDateText,
} from '../utils/ecpay.js';
import {
  type EcpayDoAction,
  isAutoCaptureWindow,
  isCaptureCancelled,
  planFullCardRefund,
} from '../utils/full-card-refund.js';
import {
  buildRefundPlan,
  earliestVoidableInvoiceDate,
} from '../utils/refund-plan.js';
import { conflictError, serviceUnavailableError } from '../refund-errors.js';

import { EcpayAllowanceInvoiceService } from './ecpay-allowance-invoice.service.js';
import {
  type DoActionParams,
  EcpayDoActionService,
  EcpayResultUnknownError,
} from './ecpay-do-action.service.js';
import { EcpayGetAllowanceListService } from './ecpay-get-allowance-list.service.js';
import { EcpayGetIssueInvoiceService } from './ecpay-get-issue-invoice.service.js';
import { EcpayInvoiceMerchantService } from './ecpay-invoice-merchant.service.js';
import { EcpayInvalidAllowanceService } from './ecpay-invalid-allowance.service.js';
import { EcpayInvalidInvoiceService } from './ecpay-invalid-invoice.service.js';
import {
  type EcpayCredentials,
  EcpayPaymentMerchantService,
} from './ecpay-payment-merchant.service.js';
import { EcpayQueryCreditDetailService } from './ecpay-query-credit-detail.service.js';
import { EcpayRateLimitedError } from './ecpay-query-trade-info.service.js';

import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import { I18nContext, I18nService } from 'nestjs-i18n';
import type { Invoice } from '../../db/schema/invoices.js';
import { invoice, invoiceAllowance } from '../../db/schema/invoices.js';
import type {
  OrderCustomerSnapshot,
  OrderStatus,
} from '../../db/schema/orders.js';
import { order } from '../../db/schema/orders.js';
import {
  prepaidPurchase,
  prepaidTicket,
} from '../../db/schema/prepaid-plans.js';
import type {
  Refund,
  RefundInvoiceAction,
  RefundItemSnapshot,
} from '../../db/schema/refunds.js';
import { refund } from '../../db/schema/refunds.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../../generated/i18n.generated.js';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { toActiveInvoice } from '../../common/utils/invoices.js';
import { getOrganizationIdBySlug } from '../../common/utils/organizations.js';
import { CouponsService } from '../../coupons/coupons.service.js';
import { syncCustomerSerials } from '../../customer-serials/customer-serials.js';
import {
  CUSTOMER_MILESTONE_EVENT,
  type CustomerMilestoneEvent,
  type CustomerMilestoneNotice,
} from '../../events/customer-milestone.event.js';
import { ORDER_STATUS_UPDATED_EVENT } from '../../events/order-status-updated.event.js';
import {
  ORDER_UPDATED_EVENT,
  type OrderUpdatedEvent,
} from '../../events/order-updated.event.js';
import { REFERRAL_REWARD_EVENT } from '../../events/referral-reward.event.js';
import {
  REFUND_SETTLED_EVENT,
  type RefundSettledEvent,
} from '../../events/refund-settled.event.js';
import { InventoryTransactionsService } from '../../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../../inventory/menu-stock.service.js';
import { notFoundError } from '../../orders/order-errors.js';
import {
  getRefundChannel,
  isRefundable,
} from '../../orders/order-transitions.js';
import { releasePrepaidTickets } from '../../prepaid-plans/prepaid-redemptions.js';
import { heldPrepaidValue } from '../../prepaid-plans/redeemed-value.js';
import { PointsService } from '../../points/points.service.js';
import { syncReferralRewards } from '../../referrals/referral-rewards.js';

const SETTLE_GRACE_MS = 10 * 60 * 1000;
const SETTLE_LEASE_MS = 15 * 60 * 1000;
const AMBIGUOUS_GRACE_MS = 30 * 60 * 1000;

const QUERY_LIMIT_PER_RUN = 20;
const RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;

const CLOSED_TRADE_STATUSES = ['已關帳', '已取消'];

const DEFAULT_INVOICE_REASON = '訂單退款';
const UNMATCHED_ALLOWANCE_ERROR = '綠界有對不到任何退款的折讓';
const UNMATCHED_ALLOWANCE_REASON = '與退款紀錄不符';
const INVALID_REASON_MAX_LENGTH = 20;
const INVOICE_RETRY_BATCH_SIZE = 20;
const SETTLE_BATCH_SIZE = 20;

const INVOICE_RETRY_BASE_MS = 10 * 60 * 1000;
const INVOICE_RETRY_MAX_MS = 24 * 60 * 60 * 1000;

// https://developers.ecpay.com.tw/7901/
const INVALID_NOTIFY_MAIL_CODE = 2007007;

const nextInvoiceRetryAt = (attempts: number): Date =>
  new Date(
    Date.now() +
      Math.min(
        INVOICE_RETRY_BASE_MS * 2 ** (attempts - 1),
        INVOICE_RETRY_MAX_MS,
      ),
  );

interface InvoiceSettlement {
  action: RefundInvoiceAction;
  allowanceNo: string | null;
  error: string | null;
  needsStaff?: boolean;
}

interface AllowanceState {
  issued: boolean;
  remaining: number;
}

interface ReconciledInvoice {
  allowance: AllowanceState | undefined;
  data: Invoice | null;
  settled: InvoiceSettlement | null;
}

interface SettlementOrder {
  customer: OrderCustomerSnapshot;
  discountCode: string | null;
  invoice: Invoice | null;
  orderStatus: OrderStatus;
  sellerId: string;
}

interface RefundSettlement {
  allocatedDiscount: number;
  amount: number;
  isFull: boolean;
  items: RefundItemSnapshot[];
}

@Injectable()
export class EcpayOrderRefundService {
  private readonly logger = new Logger(EcpayOrderRefundService.name);

  private repairing = false;
  private rateLimitedUntil = 0;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayDoActionService: EcpayDoActionService,
    private readonly ecpayInvalidInvoiceService: EcpayInvalidInvoiceService,
    private readonly ecpayAllowanceInvoiceService: EcpayAllowanceInvoiceService,
    private readonly ecpayQueryCreditDetailService: EcpayQueryCreditDetailService,
    private readonly ecpayGetIssueInvoiceService: EcpayGetIssueInvoiceService,
    private readonly couponsService: CouponsService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly pointsService: PointsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly menuStockService: MenuStockService,
    private readonly ecpayPaymentMerchantService: EcpayPaymentMerchantService,
    private readonly ecpayInvoiceMerchantService: EcpayInvoiceMerchantService,
    private readonly ecpayGetAllowanceListService: EcpayGetAllowanceListService,
    private readonly ecpayInvalidAllowanceService: EcpayInvalidAllowanceService,
  ) {}

  async previewRefund(
    organizationSlug: string,
    orderId: string,
    dto: PreviewOrderRefundDto,
  ): Promise<OrderRefundPreviewDto> {
    const found = await this.findRefundableOrder(organizationSlug, orderId);

    const previous = await this.db
      .select({ amount: refund.amount, items: refund.items })
      .from(refund)
      .where(eq(refund.orderId, orderId));

    const { allocatedDiscount, amount, isFull } = buildRefundPlan(
      found,
      previous,
      dto.items,
    );

    return { allocatedDiscount, amount, isFull };
  }

  private async findRefundableOrder(organizationSlug: string, orderId: string) {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      with: { invoices: true, items: true },
    });
    if (!found) throw notFoundError('orderNotFound');

    const inferred =
      found.items.some((item) => item.discount === null) &&
      !(await this.db.query.refund.findFirst({
        where: eq(refund.orderId, orderId),
        columns: { id: true },
      }))
        ? await this.couponsService.inferItemDiscounts(found)
        : null;

    return toActiveInvoice(
      inferred
        ? {
            ...found,
            items: found.items.map((item, index) => ({
              ...item,
              discount: inferred[index].toFixed(2),
            })),
          }
        : found,
    );
  }

  async refundOrder(
    organizationSlug: string,
    orderId: string,
    dto: CreateOrderRefundDto,
    operatorId?: string,
    assertLocked?: (tx: Pick<DrizzleDB, 'execute' | 'select'>) => Promise<void>,
    allowsUnissuedTickets = false,
  ): Promise<OrderRefundDto> {
    const found = await this.findRefundableOrder(organizationSlug, orderId);

    const { created, plan } = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          orderStatus: order.orderStatus,
          paymentDate: order.paymentDate,
          prepaidPlanId: order.prepaidPlanId,
        })
        .from(order)
        .where(eq(order.id, orderId))
        .for('update');

      if (!locked) throw notFoundError('orderNotFound');
      await assertLocked?.(tx);
      if (!locked.paymentDate) throw conflictError('notPaid');
      if (locked.orderStatus === 'OrderReturned')
        throw conflictError('alreadyRefunded');
      const unissued =
        allowsUnissuedTickets &&
        !!locked.prepaidPlanId &&
        !dto.items &&
        (await this.isIssueStopped(tx, orderId));
      if (!isRefundable(unissued ? { ...locked, prepaidPlanId: null } : locked))
        throw conflictError('notRefundable');

      const previous = await tx
        .select({ amount: refund.amount, items: refund.items })
        .from(refund)
        .where(eq(refund.orderId, orderId));

      const plan = buildRefundPlan(found, previous, dto.items);

      const channel =
        plan.amount > 0 ? getRefundChannel(found.paymentMethod) : 'manual';
      if (
        channel === 'ecpay' &&
        this.ecpayDoActionService.isAvailable &&
        isAutoCaptureWindow(new Date())
      )
        throw serviceUnavailableError('autoCaptureInProgress');

      const [created] = await tx
        .insert(refund)
        .values({
          id: randomUUID(),
          amount: String(plan.amount),
          channel,
          status: channel === 'manual' ? 'refunded' : 'pending',
          items: plan.items,
          operatorId,
          orderId,
          reason: dto.reason,
          reasonCode: dto.reasonCode,
          scope: plan.isFull ? 'full' : 'partial',
        })
        .returning();

      if (unissued)
        await tx
          .update(prepaidPurchase)
          .set({ refundId: created.id })
          .where(eq(prepaidPurchase.orderId, orderId));

      return { created, plan };
    });

    let refunded = created;

    if (created.channel === 'ecpay') {
      if (!found.merchantTradeNo || !found.tradeNo) {
        await this.db.delete(refund).where(eq(refund.id, created.id));

        throw conflictError('noEcpayTransaction');
      }

      try {
        const params = {
          amount: plan.amount,
          merchantTradeNo: found.merchantTradeNo,
          tradeNo: found.tradeNo,
        };
        const credentials = await this.ecpayPaymentMerchantService.forTrade(
          found.merchantTradeNo,
        );
        const actions = await this.planCardRefund(
          found,
          plan.amount,
          credentials,
        );
        const result = await this.executeCardRefund(
          actions,
          params,
          credentials,
        );

        [refunded] = await this.db
          .update(refund)
          .set({
            ecpayRtnCode: result?.RtnCode,
            ecpayRtnMsg: result?.RtnMsg,
            status: 'refunded',
          })
          .where(eq(refund.id, created.id))
          .returning()
          // 已經退刷，只是沒記下結果；刪掉紀錄會讓重試再退一次
          .catch((error: unknown) => {
            throw new EcpayResultUnknownError(error);
          });
      } catch (error) {
        if (error instanceof EcpayResultUnknownError) {
          this.logger.error(
            `退款 ${created.id} 送出後未取得綠界回覆或沒有記下結果，保留待對帳`,
            error,
          );

          throw serviceUnavailableError('resultUnknown');
        }

        await this.db.delete(refund).where(eq(refund.id, created.id));

        throw this.toRefundFailure(error);
      }
    }

    await this.settle(refunded, found, plan).catch((error) =>
      this.logger.error(`退款 ${refunded.id} 的後續處理失敗，待補正`, error),
    );

    const [final] = await this.selectRefunds(eq(refund.id, created.id));

    return final;
  }

  // 綠界發行不出券時款項還是一般的信用卡交易，可以直接退刷；發行中的不能退，否則會退了款又拿到券
  private async isIssueStopped(
    tx: Pick<DrizzleDB, 'select'>,
    orderId: string,
  ): Promise<boolean> {
    const [purchase] = await tx
      .select()
      .from(prepaidPurchase)
      .where(eq(prepaidPurchase.orderId, orderId))
      .for('update');
    if (!purchase || purchase.issuedAt) return false;
    if (purchase.issueRequestedAt || !purchase.issueError)
      throw conflictError('prepaidTicketsIssuing');

    return true;
  }

  private async planCardRefund(
    found: { authorizationNo: string | null; id: string; total: string },
    amount: number,
    credentials: EcpayCredentials,
  ): Promise<EcpayDoAction[]> {
    if (
      !found.authorizationNo ||
      amount !== Math.round(Number(found.total)) ||
      !this.ecpayQueryCreditDetailService.isAvailable(credentials) ||
      Date.now() < this.rateLimitedUntil
    )
      return [ECPAY_DO_ACTION.Refund];

    try {
      const { RtnValue: value } =
        await this.ecpayQueryCreditDetailService.queryCreditDetail(
          { amount, authorizationNo: found.authorizationNo },
          credentials,
        );
      const plan = value ? planFullCardRefund(value, amount) : 'unclear';
      if (plan === 'refunded') {
        this.logger.warn(`訂單 ${found.id} 在綠界已退刷，直接完成退款`);

        return [];
      }

      return plan === 'unclear' ? [ECPAY_DO_ACTION.Refund] : plan;
    } catch (error) {
      if (error instanceof EcpayRateLimitedError)
        this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;

      this.logger.warn(
        `訂單 ${found.id} 退款前查不到綠界關帳狀態，改以退刷送出：${error instanceof Error ? error.message : String(error)}`,
      );

      return [ECPAY_DO_ACTION.Refund];
    }
  }

  private async executeCardRefund(
    actions: EcpayDoAction[],
    params: DoActionParams,
    credentials: EcpayCredentials,
  ): Promise<DoActionEcpayResponseDto | undefined> {
    let result: DoActionEcpayResponseDto | undefined;

    for (const [index, action] of actions.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        result = await this.ecpayDoActionService.execute(
          action,
          params,
          credentials,
        );
      } catch (error) {
        // 關帳已取消但還沒放棄授權，保留待對帳，由補正排程接著放棄
        throw index > 0 ? new EcpayResultUnknownError(error) : error;
      }
    }

    return result;
  }

  // 退券由 PrepaidTicketRefundService 逐張送綠界，款項確定退回後才進到這裡
  async settleRefund(refundId: string): Promise<void> {
    const [created] = await this.db
      .select()
      .from(refund)
      .where(eq(refund.id, refundId));
    const row =
      created &&
      (await this.db.query.order.findFirst({
        where: eq(order.id, created.orderId),
        with: { invoices: true },
      }));
    if (!row) return;

    await this.settle(
      created,
      toActiveInvoice(row),
      this.toSettlement(created),
    );
  }

  private async settle(
    created: Refund,
    found: SettlementOrder,
    plan: RefundSettlement,
  ): Promise<void> {
    const claimed = await this.claim(created);
    if (!claimed) return;

    if (claimed.invoiceAction === null) {
      const invoiceResult = await this.settleInvoiceReconciled(found, plan, {
        operatorId: claimed.operatorId ?? undefined,
        reason: claimed.reason ?? undefined,
        reconcile: created.status === 'settling',
        refundId: claimed.id,
      });

      await this.db
        .update(refund)
        .set(this.toInvoiceFields(invoiceResult, claimed.invoiceAttempts + 1))
        .where(eq(refund.id, claimed.id));
    }

    let offerStockChanged = false;
    let milestoneNotices: CustomerMilestoneNotice[] = [];
    let referralRewardsChanged = false;
    const settled = await this.db.transaction(async (tx) => {
      const [{ orderStatus, prepaidValue, sellerId, total, userId }] = await tx
        .select({
          orderStatus: order.orderStatus,
          prepaidValue: order.prepaidValue,
          sellerId: order.sellerId,
          total: order.total,
          userId: order.userId,
        })
        .from(order)
        .where(eq(order.id, claimed.orderId))
        .for('update');

      const [current] = await tx
        .select({ status: refund.status })
        .from(refund)
        .where(eq(refund.id, claimed.id))
        .for('update');
      if (current?.status !== 'settling') return false;

      const [{ refunded }] = await tx
        .select({
          refunded: sql<number>`COALESCE(SUM(${refund.amount}), 0)`.mapWith(
            Number,
          ),
        })
        .from(refund)
        .where(
          and(
            eq(refund.orderId, claimed.orderId),
            eq(refund.status, 'settled'),
          ),
        );
      await releasePrepaidTickets(
        tx,
        claimed.orderId,
        plan.isFull
          ? null
          : new Map(
              plan.items.map(({ orderItemId, quantity }) => [
                orderItemId,
                quantity,
              ]),
            ),
      );

      const [{ held }] = await tx
        .select({
          held: sql<number>`${heldPrepaidValue()}`.mapWith(Number),
        })
        .from(order)
        .where(eq(order.id, claimed.orderId));
      const salesAmount = Math.round(Number(total)) + Number(prepaidValue);
      const refundedAmount =
        refunded + plan.amount + Number(prepaidValue) - held;

      await this.pointsService.revokeForOrder(tx, {
        orderBecomesTerminal: plan.isFull || orderStatus === 'OrderReturned',
        orderId: claimed.orderId,
        refundedRatio: salesAmount
          ? Math.min(refundedAmount / salesAmount, 1)
          : 0,
      });

      if (plan.isFull && found.discountCode)
        await this.couponsService.restore(tx, {
          code: found.discountCode,
          orderId: claimed.orderId,
        });

      if (plan.isFull)
        await tx
          .update(order)
          .set({ orderStatus: 'OrderReturned' })
          .where(eq(order.id, claimed.orderId));

      await this.couponsService.revokeUnearnedSpendCoupons(tx, claimed.orderId);

      if (plan.isFull)
        offerStockChanged = await this.inventoryTransactionsService.restoreAll(
          claimed.orderId,
          tx,
        );

      await tx
        .update(refund)
        .set({ status: 'settled' })
        .where(eq(refund.id, claimed.id));

      if (plan.isFull) {
        const visits = [{ id: claimed.orderId, sellerId, userId }];
        milestoneNotices = await syncCustomerSerials(tx, visits);
        referralRewardsChanged = await syncReferralRewards(tx, visits);
      }

      return true;
    });
    if (!settled) return;

    if (milestoneNotices.length)
      this.eventEmitter.emit(CUSTOMER_MILESTONE_EVENT, {
        notices: milestoneNotices,
      } satisfies CustomerMilestoneEvent);
    if (referralRewardsChanged) this.eventEmitter.emit(REFERRAL_REWARD_EVENT);

    if (plan.isFull) {
      this.eventEmitter.emit(ORDER_STATUS_UPDATED_EVENT, {
        orderId: claimed.orderId,
        orderStatus: 'OrderReturned',
        organizationId: found.sellerId,
      });
      void this.menuStockService.refresh(found.sellerId, offerStockChanged);
    } else
      this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
        orderId: claimed.orderId,
        organizationId: found.sellerId,
      } satisfies OrderUpdatedEvent);

    this.eventEmitter.emit(REFUND_SETTLED_EVENT, {
      orderId: claimed.orderId,
      organizationId: found.sellerId,
      reasonCode: claimed.reasonCode,
      refundId: claimed.id,
    } satisfies RefundSettledEvent);
  }

  /**
   * 只有把 refunded 推進到 settling 的那個呼叫者能往下走，
   * 其餘（補正 cron 與進行中的 settle 重疊時）直接放棄，
   * 否則同一筆退款會對綠界開出兩張折讓、對顧客扣兩次點數。
   */
  private async claim(created: Refund): Promise<Refund | undefined> {
    const [claimed] = await this.db
      .update(refund)
      .set({ status: 'settling' })
      .where(
        and(
          eq(refund.id, created.id),
          or(
            eq(refund.status, 'refunded'),
            and(
              eq(refund.status, 'settling'),
              lt(refund.updatedAt, new Date(Date.now() - SETTLE_LEASE_MS)),
            ),
          ),
        ),
      )
      .returning();

    return claimed;
  }

  private toSettlement(created: Refund): RefundSettlement {
    const items = created.items ?? [];
    const amount = Number(created.amount);

    return {
      allocatedDiscount:
        items.reduce((sum, item) => sum + Number(item.amount), 0) - amount,
      amount,
      isFull: created.scope === 'full',
      items,
    };
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async repairInterruptedRefunds(): Promise<void> {
    if (this.repairing) return;

    this.repairing = true;
    try {
      await this.repair();
      await this.retryFailedInvoiceSettlements();
    } catch (error) {
      this.logger.error('退款補正失敗', error);
    } finally {
      this.repairing = false;
    }
  }

  private async retryFailedInvoiceSettlements(): Promise<void> {
    const now = new Date();

    const failed = await this.db
      .select()
      .from(refund)
      .where(
        and(
          eq(refund.invoiceAction, 'failed'),
          lte(refund.invoiceRetryAt, now),
        ),
      )
      .orderBy(asc(refund.invoiceRetryAt))
      .limit(INVOICE_RETRY_BATCH_SIZE);

    for (const [index, created] of failed.entries()) {
      const attempts = created.invoiceAttempts + 1;

      const [claimed] = await this.db
        .update(refund)
        .set({
          invoiceAttempts: attempts,
          // 不能先清成 null，否則店員此時按重試會同時開出兩張折讓
          invoiceRetryAt: nextInvoiceRetryAt(attempts),
        })
        .where(
          and(
            eq(refund.id, created.id),
            eq(refund.invoiceAction, 'failed'),
            lte(refund.invoiceRetryAt, now),
          ),
        )
        .returning();
      if (!claimed) continue;

      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        const action = await this.settleInvoiceForRefund(claimed);

        if (action && action !== 'failed')
          this.logger.warn(
            `退款 ${claimed.id} 的發票處理先前失敗，已補正為 ${action}`,
          );
      } catch (error) {
        this.logger.error(`退款 ${claimed.id} 的發票補正失敗`, error);
      }
    }
  }

  async retryInvoiceSettlement(
    organizationSlug: string,
    orderId: string,
    refundId: string,
  ): Promise<OrderRefundDto> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const [found] = await this.db
      .select({ id: refund.id })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .where(
        and(
          eq(refund.id, refundId),
          eq(order.id, orderId),
          eq(order.sellerId, organizationId),
        ),
      );
    if (!found) throw notFoundError('orderNotFound');

    const [claimed] = await this.db
      .update(refund)
      .set({
        invoiceAction: 'failed',
        invoiceAttempts: 1,
        invoiceRetryAt: nextInvoiceRetryAt(1),
      })
      .where(
        and(
          eq(refund.id, refundId),
          isNotNull(refund.invoiceError),
          isNull(refund.invoiceRetryAt),
        ),
      )
      .returning();
    if (!claimed) throw conflictError('invoiceRetryUnavailable');

    await this.settleInvoiceForRefund(claimed, claimed.invoiceError);

    this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
      orderId,
      organizationId,
    } satisfies OrderUpdatedEvent);

    const [final] = await this.selectRefunds(eq(refund.id, refundId));

    return final;
  }

  private async reconcileInvoice(
    data: Invoice | null,
    amount: number,
    refundId: string,
    confirmedError: string | null,
  ): Promise<ReconciledInvoice> {
    const query = data?.status === 'issued' ? toGetIssueQuery(data) : null;
    if (!data || !query) return { allowance: undefined, data, settled: null };

    const credentials = await this.ecpayInvoiceMerchantService.get(
      data.merchantId,
    );
    const result = await this.ecpayGetIssueInvoiceService.getIssue(
      credentials,
      query,
    );

    if (result.IIS_Invalid_Status === '1') {
      const [voided] = await this.db
        .update(invoice)
        .set({ status: 'voided', voidedAt: new Date() })
        .where(eq(invoice.id, data.id))
        .returning();

      this.logger.warn(
        `發票 ${data.invoiceNumber} 已於綠界作廢但本機未記錄，重試時已對齊`,
      );

      return {
        allowance: undefined,
        data: voided,
        settled: { action: 'voided', allowanceNo: null, error: null },
      };
    }

    const salesAmount = Number(result.IIS_Sales_Amount);
    const remaining = Number(result.IIS_Remain_Allowance_Amt);

    if (!Number.isFinite(salesAmount) || !Number.isFinite(remaining)) {
      this.logger.warn(
        `發票 ${data.invoiceNumber} 查不到綠界折讓額度，改以本機紀錄判斷`,
      );

      return { allowance: undefined, data, settled: null };
    }

    const recorded = await this.db
      .select({
        allowanceNo: invoiceAllowance.allowanceNo,
        amount: invoiceAllowance.amount,
      })
      .from(invoiceAllowance)
      .where(eq(invoiceAllowance.invoiceId, data.id));
    const missing =
      salesAmount -
      recorded.reduce((sum, row) => sum + Number(row.amount), 0) -
      remaining;

    if (missing > 0 && data.invoiceDate && data.invoiceNumber) {
      const recordedNos = new Set(recorded.map((row) => row.allowanceNo));
      const unrecorded = (
        await this.ecpayGetAllowanceListService.listByInvoice(credentials, {
          invoiceDate: toInvoiceDateText(data.invoiceDate),
          invoiceNumber: data.invoiceNumber,
        })
      ).filter(
        (row) =>
          row.IA_Invalid_Status !== '1' && !recordedNos.has(row.IA_Allow_No),
      );
      const match = unrecorded.find(
        (row) => Number(row.IA_Total_Tax_Amount) === amount,
      );

      if (match) {
        await this.db.insert(invoiceAllowance).values({
          id: randomUUID(),
          allowanceNo: match.IA_Allow_No,
          amount: String(amount),
          invoiceId: data.id,
          issuedAt: fromEcpayDateTime(match.IA_Date),
          refundId,
          remainingAmount: String(remaining),
        });

        this.logger.warn(
          `折讓 ${match.IA_Allow_No} 已於綠界開立但本機未記錄，重試時已補上（發票 ${data.invoiceNumber}，${amount} 元）`,
        );

        return {
          allowance: undefined,
          data,
          settled: {
            action: 'allowance',
            allowanceNo: match.IA_Allow_No,
            error: null,
          },
        };
      }

      const awaiting = await this.db
        .select({ amount: refund.amount })
        .from(refund)
        .where(
          and(
            eq(refund.orderId, data.orderId),
            ne(refund.id, refundId),
            or(
              isNull(refund.invoiceAction),
              eq(refund.invoiceAction, 'failed'),
              isNotNull(refund.invoiceError),
            ),
          ),
        );
      const isAwaited = unrecorded.some((row) =>
        awaiting.some(
          (other) => Number(other.amount) === row.IA_Total_Tax_Amount,
        ),
      );

      const found = unrecorded
        .map((row) => `${row.IA_Allow_No}（${row.IA_Total_Tax_Amount} 元）`)
        .join('、');

      if (!unrecorded.length || isAwaited)
        return {
          allowance: undefined,
          data,
          settled: {
            action: 'failed',
            allowanceNo: null,
            error: `綠界有還沒對到退款的折讓：${found || `共 ${missing} 元`}，系統會先核對同一張訂單的其他退款`,
          },
        };

      if (
        !confirmedError?.startsWith(UNMATCHED_ALLOWANCE_ERROR) ||
        !unrecorded.every((row) => confirmedError.includes(row.IA_Allow_No))
      ) {
        this.logger.error(
          `發票 ${data.invoiceNumber} 在綠界有 ${missing} 元折讓對不到任何退款，待店員確認：${found}`,
        );

        return {
          allowance: undefined,
          data,
          settled: {
            action: 'failed',
            allowanceNo: null,
            error: `${UNMATCHED_ALLOWANCE_ERROR}：${found}，和這筆退款的 ${amount} 元不同。按「重新處理發票」會作廢這些折讓，再照這筆退款重新開立`,
            needsStaff: true,
          },
        };
      }

      for (const row of unrecorded) {
        await this.ecpayInvalidAllowanceService.invalidAllowance(credentials, {
          AllowanceNo: row.IA_Allow_No,
          InvoiceNo: data.invoiceNumber,
          Reason: UNMATCHED_ALLOWANCE_REASON,
        });

        this.logger.warn(
          `折讓 ${row.IA_Allow_No} 對不到任何退款，店員確認後已作廢（發票 ${data.invoiceNumber}，${row.IA_Total_Tax_Amount} 元）`,
        );
      }

      const restored =
        remaining +
        unrecorded.reduce((sum, row) => sum + row.IA_Total_Tax_Amount, 0);

      return {
        allowance: { issued: restored < salesAmount, remaining: restored },
        data,
        settled: null,
      };
    }

    return {
      allowance: { issued: remaining < salesAmount, remaining },
      data,
      settled: null,
    };
  }

  private async settleInvoiceForRefund(
    claimed: Refund,
    confirmedError: string | null = null,
  ): Promise<RefundInvoiceAction | null> {
    const row = await this.db.query.order.findFirst({
      where: eq(order.id, claimed.orderId),
      with: { invoices: true },
    });
    if (!row) return null;

    const found = toActiveInvoice(row);

    const result = await this.settleInvoiceReconciled(
      found,
      this.toSettlement(claimed),
      {
        confirmedError,
        operatorId: claimed.operatorId ?? undefined,
        reason: claimed.reason ?? undefined,
        reconcile: true,
        refundId: claimed.id,
      },
    );

    await this.db
      .update(refund)
      .set(this.toInvoiceFields(result, claimed.invoiceAttempts))
      // 處理期間店員作廢重開發票時會重設次數，舊結果不能蓋掉，否則新發票不會再開折讓
      .where(
        and(
          eq(refund.id, claimed.id),
          eq(refund.invoiceAction, 'failed'),
          eq(refund.invoiceAttempts, claimed.invoiceAttempts),
        ),
      );

    return result.action;
  }

  private async settleInvoiceReconciled(
    found: SettlementOrder,
    plan: RefundSettlement,
    {
      confirmedError = null,
      operatorId,
      reason,
      reconcile,
      refundId,
    }: {
      confirmedError?: string | null;
      operatorId?: string;
      reason?: string;
      reconcile: boolean;
      refundId: string;
    },
  ): Promise<InvoiceSettlement> {
    const issued = await this.allowanceForRefund(refundId);
    if (issued)
      return {
        action: 'allowance',
        allowanceNo: issued.allowanceNo,
        error: null,
      };

    const latest = found.invoice
      ? await this.latestAllowance(found.invoice.id)
      : undefined;

    let reconciled: ReconciledInvoice;

    try {
      reconciled = reconcile
        ? await this.reconcileInvoice(
            found.invoice,
            plan.amount,
            refundId,
            confirmedError,
          )
        : { allowance: undefined, data: found.invoice, settled: null };
    } catch (error) {
      return {
        action: 'failed',
        allowanceNo: null,
        error: `發票現況查證失敗：${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (reconciled.settled) return reconciled.settled;

    // 訂單轉為已退款前，正在進行的開票仍可能完成，所以不能只看退款是不是全額
    if (
      reconciled.data?.status === 'pending' &&
      found.orderStatus === 'OrderReturned'
    )
      return { action: 'none', allowanceNo: null, error: null };

    try {
      return await this.settleInvoice(reconciled.data, plan, {
        allowance: reconciled.allowance,
        latest,
        notifyEmail:
          reconciled.data?.email || found.customer.email || undefined,
        operatorId,
        reason,
        refundId,
      });
    } catch (error) {
      return {
        action: 'failed',
        allowanceNo: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private toInvoiceFields(
    result: InvoiceSettlement,
    attempts: number,
  ): {
    allowanceNo: string | null;
    invoiceAction: RefundInvoiceAction;
    invoiceAttempts: number;
    invoiceError: string | null;
    invoiceRetryAt: Date | null;
  } {
    return {
      allowanceNo: result.allowanceNo,
      invoiceAction: result.action,
      invoiceAttempts: attempts,
      invoiceError: result.error,
      invoiceRetryAt:
        result.action === 'failed' && !result.needsStaff
          ? nextInvoiceRetryAt(attempts)
          : null,
    };
  }

  private async repair(): Promise<void> {
    const interrupted = await this.db
      .select()
      .from(refund)
      .where(
        or(
          and(
            eq(refund.status, 'refunded'),
            lt(refund.updatedAt, new Date(Date.now() - SETTLE_GRACE_MS)),
          ),
          and(
            eq(refund.status, 'settling'),
            lt(refund.updatedAt, new Date(Date.now() - SETTLE_LEASE_MS)),
          ),
        ),
      )
      .orderBy(asc(refund.updatedAt))
      .limit(SETTLE_BATCH_SIZE);

    for (const [index, created] of interrupted.entries()) {
      const row = await this.db.query.order.findFirst({
        where: eq(order.id, created.orderId),
        with: { invoices: true },
      });
      if (!row) continue;

      const found = toActiveInvoice(row);

      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        await this.settle(created, found, this.toSettlement(created));

        this.logger.warn(`退款 ${created.id} 的後續處理先前中斷，已補正`);
      } catch (error) {
        this.logger.error(`退款 ${created.id} 補正失敗`, error);
      }
    }

    const ambiguous = await this.db
      .select({
        id: refund.id,
        amount: refund.amount,
        orderId: refund.orderId,
        reasonCode: refund.reasonCode,
      })
      .from(refund)
      .where(
        and(
          eq(refund.status, 'pending'),
          eq(refund.channel, 'ecpay'),
          lt(refund.createdAt, new Date(Date.now() - AMBIGUOUS_GRACE_MS)),
          notExists(
            this.db
              .select({ id: prepaidTicket.id })
              .from(prepaidTicket)
              .where(eq(prepaidTicket.refundId, refund.id)),
          ),
        ),
      )
      .orderBy(asc(refund.createdAt));
    if (!ambiguous.length) return;

    const unresolved = await this.reconcilePending(ambiguous);

    if (unresolved.length)
      this.logger.error(
        `有 ${unresolved.length} 筆退款停在未確認狀態，請至綠界後台核對是否已退款：${unresolved
          .map(({ id, orderId }) => `${id}（訂單 ${orderId}）`)
          .join('、')}`,
      );
  }

  private async reconcilePending(
    pending: Pick<Refund, 'amount' | 'id' | 'orderId' | 'reasonCode'>[],
  ): Promise<{ id: string; orderId: string }[]> {
    if (Date.now() < this.rateLimitedUntil) return pending;

    const unresolved: { id: string; orderId: string }[] = [];

    let queried = 0;

    for (const row of pending) {
      try {
        // 沒有商家檢查碼的特店查不了，不能佔掉其他退款的查詢額度
        const queryable = await this.findQueryable(row.orderId);
        if (!queryable || queried >= QUERY_LIMIT_PER_RUN) {
          unresolved.push(row);
          continue;
        }

        if (queried > 0) await sleep(QUERY_INTERVAL_MS);
        queried += 1;

        const resolved = await this.resolvePending(row, queryable);
        if (!resolved) unresolved.push(row);
      } catch (error) {
        if (error instanceof EcpayRateLimitedError) {
          this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          this.logger.error(
            `綠界信用卡明細查詢已限速，暫停退款對帳 ${RATE_LIMIT_COOLDOWN_MS / 60000} 分鐘`,
          );

          unresolved.push(row);
          break;
        }

        this.logger.warn(
          `退款 ${row.id} 對帳失敗：${error instanceof Error ? error.message : String(error)}`,
        );

        unresolved.push(row);
      }
    }

    return unresolved;
  }

  private async findQueryable(orderId: string) {
    const data = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      with: { invoices: true },
    });
    if (!data?.authorizationNo || !data.merchantTradeNo) return null;

    const credentials = await this.ecpayPaymentMerchantService.forTrade(
      data.merchantTradeNo,
    );

    return this.ecpayQueryCreditDetailService.isAvailable(credentials)
      ? {
          authorizationNo: data.authorizationNo,
          credentials,
          found: toActiveInvoice(data),
        }
      : null;
  }

  private async resolvePending(
    row: Pick<Refund, 'amount' | 'id' | 'orderId' | 'reasonCode'>,
    {
      authorizationNo,
      credentials,
      found,
    }: NonNullable<Awaited<ReturnType<typeof this.findQueryable>>>,
  ): Promise<boolean> {
    const result = await this.ecpayQueryCreditDetailService.queryCreditDetail(
      {
        amount: Math.round(Number(found.total)),
        authorizationNo,
      },
      credentials,
    );

    const value = result.RtnValue;
    if (!value) return false;

    const refunded =
      Number(row.amount) === Math.round(Number(found.total))
        ? await this.finishFullRefund(
            found,
            value,
            // 顧客以為已經取消，沒退成就要再退一次，不能當作沒取消而開始製作
            row.reasonCode === 'customerSelfCancelled' &&
              found.orderStatus === 'OrderProcessing' &&
              !found.firedAt,
            credentials,
          )
        : await this.isPartialRefundDone(row, value);

    if (refunded) {
      await this.db
        .update(refund)
        .set({ status: 'refunded' })
        .where(and(eq(refund.id, row.id), eq(refund.status, 'pending')));

      this.logger.warn(`退款 ${row.id} 經對帳確認已退刷，接續後續處理`);

      const [reclaimed] = await this.db
        .select()
        .from(refund)
        .where(eq(refund.id, row.id));

      await this.settle(reclaimed, found, this.toSettlement(reclaimed));

      return true;
    }

    if (refunded === false) {
      await this.db
        .delete(refund)
        .where(and(eq(refund.id, row.id), eq(refund.status, 'pending')));

      this.logger.warn(`退款 ${row.id} 經對帳確認未退刷，已移除該筆紀錄`);

      return true;
    }

    return false;
  }

  private async finishFullRefund(
    found: {
      merchantTradeNo: string | null;
      total: string;
      tradeNo: string | null;
    },
    value: QueryCreditDetailEcpayValueDto,
    resend: boolean,
    credentials: EcpayCredentials,
  ): Promise<boolean | undefined> {
    const amount = Math.round(Number(found.total));
    const plan = planFullCardRefund(value, amount);
    if (plan === 'unclear') return undefined;
    if (plan === 'refunded') return true;
    if (!resend && !isCaptureCancelled(value)) return false;

    if (
      !found.merchantTradeNo ||
      !found.tradeNo ||
      isAutoCaptureWindow(new Date())
    )
      return undefined;

    await this.executeCardRefund(
      plan,
      {
        amount,
        merchantTradeNo: found.merchantTradeNo,
        tradeNo: found.tradeNo,
      },
      credentials,
    );

    return true;
  }

  private async isPartialRefundDone(
    row: { amount: string; orderId: string },
    value: QueryCreditDetailEcpayValueDto,
  ): Promise<boolean | undefined> {
    if (!CLOSED_TRADE_STATUSES.includes(value.status)) return undefined;

    const refundedAtEcpay = Number(value.amount) - Number(value.clsamt);
    if (!Number.isFinite(refundedAtEcpay)) return undefined;

    const confirmed = await this.sumConfirmedRefunds(row.orderId);
    if (refundedAtEcpay >= confirmed + Number(row.amount)) return true;

    return refundedAtEcpay <= confirmed ? false : undefined;
  }

  private async sumConfirmedRefunds(orderId: string): Promise<number> {
    const rows = await this.db
      .select({ amount: refund.amount })
      .from(refund)
      .where(
        and(
          eq(refund.orderId, orderId),
          eq(refund.channel, 'ecpay'),
          ne(refund.status, 'pending'),
        ),
      );

    return rows.reduce((sum, { amount }) => sum + Number(amount), 0);
  }

  async findByOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<OrderRefundDto[]> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db
      .select({ id: order.id })
      .from(order)
      .where(and(eq(order.id, orderId), eq(order.sellerId, organizationId)));
    if (!found.length) throw notFoundError('orderNotFound');

    return this.selectRefunds(eq(refund.orderId, orderId));
  }

  private selectRefunds(where: SQL) {
    return this.db
      .select({
        id: refund.id,
        allowanceNo: refund.allowanceNo,
        amount: refund.amount,
        channel: refund.channel,
        createdAt: refund.createdAt,
        invoiceAction: refund.invoiceAction,
        invoiceError: refund.invoiceError,
        invoiceRetryAt: refund.invoiceRetryAt,
        items: refund.items,
        operatorName: user.name,
        operatorEmail: user.email,
        operatorDeleted: sql<boolean>`${refund.operatorId} IS NOT NULL AND ${user.id} IS NULL`,
        reason: refund.reason,
        reasonCode: refund.reasonCode,
        scope: refund.scope,
        status: refund.status,
      })
      .from(refund)
      .leftJoin(user, eq(user.id, refund.operatorId))
      .where(where)
      .orderBy(desc(refund.createdAt));
  }

  private toRefundFailure(error: unknown): unknown {
    if (error instanceof ServiceUnavailableException) return error;
    if (error instanceof Error) return new ConflictException(error.message);

    return error;
  }

  private async settleInvoice(
    data: Invoice | null,
    plan: {
      allocatedDiscount: number;
      amount: number;
      items: RefundItemSnapshot[];
      isFull: boolean;
    },
    {
      allowance,
      latest,
      notifyEmail,
      operatorId,
      reason,
      refundId,
    }: {
      allowance?: AllowanceState;
      latest: { remainingAmount: string } | undefined;
      notifyEmail?: string;
      operatorId?: string;
      reason?: string;
      refundId: string;
    },
  ): Promise<InvoiceSettlement> {
    if (!data) return { action: 'none', allowanceNo: null, error: null };

    if (data.status === 'pending' || data.status === 'issuing')
      return {
        action: 'failed',
        allowanceNo: null,
        error: `退款時發票尚未開立（${data.status}），待開立後補處理`,
      };

    if (data.status !== 'issued' || !data.invoiceNumber || !data.invoiceDate)
      return { action: 'none', allowanceNo: null, error: null };

    const invoiceDateText = toInvoiceDateText(data.invoiceDate);

    const voidable =
      plan.isFull &&
      !latest &&
      !allowance?.issued &&
      data.invoiceDate >= earliestVoidableInvoiceDate(new Date());

    try {
      const credentials = await this.ecpayInvoiceMerchantService.get(
        data.merchantId,
      );

      if (voidable) {
        const voidReason = (reason || DEFAULT_INVOICE_REASON).slice(
          0,
          INVALID_REASON_MAX_LENGTH,
        );

        try {
          await this.ecpayInvalidInvoiceService.invalidInvoice(credentials, {
            InvoiceDate: invoiceDateText,
            InvoiceNo: data.invoiceNumber,
            Reason: voidReason,
          });

          try {
            await this.db
              .update(invoice)
              .set({
                status: 'voided',
                voidedAt: new Date(),
                voidedBy: operatorId,
                voidReason,
              })
              .where(eq(invoice.id, data.id));
          } catch (writeError) {
            this.logger.error(
              `發票 ${data.invoiceNumber} 已於綠界作廢但寫入失敗，待補正：${writeError instanceof Error ? writeError.message : String(writeError)}`,
            );

            return {
              action: 'failed',
              allowanceNo: null,
              error: `發票已作廢但本機未寫入（${data.invoiceNumber}）`,
            };
          }

          return { action: 'voided', allowanceNo: null, error: null };
        } catch (error) {
          if (!(error instanceof EcpayRejectedError)) throw error;

          this.logger.warn(
            `發票 ${data.invoiceNumber} 作廢失敗，改開折讓：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (plan.amount <= 0)
        return { action: 'none', allowanceNo: null, error: null };

      this.assertAllowanceHeadroom(allowance, latest, plan.amount);

      const allowanceRequest = {
        AllowanceAmount: plan.amount,
        InvoiceDate: invoiceDateText,
        InvoiceNo: data.invoiceNumber,
        Items: this.buildAllowanceItems(plan),
        Reason: reason || DEFAULT_INVOICE_REASON,
      };
      const result = await this.ecpayAllowanceInvoiceService
        .allowanceInvoice(credentials, {
          ...allowanceRequest,
          AllowanceNotify: notifyEmail ? 'E' : 'N',
          NotifyMail: notifyEmail,
        })
        .catch((error: unknown) => {
          if (
            !(error instanceof EcpayRejectedError) ||
            error.code !== INVALID_NOTIFY_MAIL_CODE
          )
            throw error;

          return this.ecpayAllowanceInvoiceService.allowanceInvoice(
            credentials,
            { ...allowanceRequest, AllowanceNotify: 'N' },
          );
        });

      try {
        await this.db.insert(invoiceAllowance).values({
          id: randomUUID(),
          allowanceNo: result.IA_Allow_No,
          amount: String(plan.amount),
          invoiceId: data.id,
          refundId,
          issuedAt: fromEcpayDateTime(result.IA_Date),
          remainingAmount: String(result.IA_Remain_Allowance_Amt),
        });
      } catch (writeError) {
        this.logger.error(
          `折讓 ${result.IA_Allow_No} 已開立但寫入失敗，待補正：${writeError instanceof Error ? writeError.message : String(writeError)}`,
        );

        return {
          action: 'failed',
          allowanceNo: null,
          error: `折讓已開立但本機未寫入（${result.IA_Allow_No}）`,
        };
      }

      return {
        action: 'allowance',
        allowanceNo: result.IA_Allow_No,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `退款已完成但發票處理失敗（發票 ${data.invoiceNumber}）：${message}`,
      );

      return {
        action: 'failed',
        allowanceNo: null,
        error: message,
      };
    }
  }

  private async allowanceForRefund(
    refundId: string,
  ): Promise<{ allowanceNo: string } | undefined> {
    const [issued] = await this.db
      .select({ allowanceNo: invoiceAllowance.allowanceNo })
      .from(invoiceAllowance)
      .where(eq(invoiceAllowance.refundId, refundId))
      .limit(1);

    return issued;
  }

  private async latestAllowance(
    invoiceId: string,
  ): Promise<{ remainingAmount: string } | undefined> {
    const [latest] = await this.db
      .select({ remainingAmount: invoiceAllowance.remainingAmount })
      .from(invoiceAllowance)
      .where(eq(invoiceAllowance.invoiceId, invoiceId))
      .orderBy(desc(invoiceAllowance.createdAt))
      .limit(1);

    return latest;
  }

  private assertAllowanceHeadroom(
    allowance: AllowanceState | undefined,
    latest: { remainingAmount: string } | undefined,
    amount: number,
  ): void {
    const remaining = allowance
      ? allowance.remaining
      : latest && Number(latest.remainingAmount);

    if (remaining === undefined) return;
    if (!Number.isFinite(remaining) || amount <= remaining) return;

    const message = this.i18n.t('common.refunds.allowanceExceeded', {
      args: { amount, remaining },
      lang: I18nContext.current()?.lang,
    });

    // 本機額度可能落後綠界，只有綠界給的數字才算定論，其餘留給下一輪 reconcile 重判
    throw allowance ? new EcpayRejectedError(message) : new Error(message);
  }

  private buildAllowanceItems(plan: {
    allocatedDiscount: number;
    items: RefundItemSnapshot[];
  }): AllowanceInvoiceEcpayItemDto[] {
    const items: AllowanceInvoiceEcpayItemDto[] = plan.items
      .filter(({ amount }) => Number(amount) > 0)
      .map((item, index) => ({
        ItemAmount: Number(item.amount),
        ItemCount: item.quantity,
        ItemName: item.menuItemName,
        ItemPrice: Number(item.unitPrice),
        ItemSeq: index + 1,
        ItemWord: ITEM_WORD,
      }));

    if (plan.allocatedDiscount !== 0)
      items.push({
        ItemAmount: -plan.allocatedDiscount,
        ItemCount: 1,
        ItemName: plan.allocatedDiscount > 0 ? '折扣' : '尾差',
        ItemPrice: -plan.allocatedDiscount,
        ItemSeq: items.length + 1,
        ItemWord: ITEM_WORD,
      });

    return items;
  }
}
