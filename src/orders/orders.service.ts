import { createHash, randomBytes, randomUUID } from 'crypto';

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';

import { EventEmitter2 } from '@nestjs/event-emitter';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import {
  Column,
  SQL,
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { I18nContext } from 'nestjs-i18n';
import { auditLog } from '../db/schema/audit.js';
import { cashDevice } from '../db/schema/cash-devices.js';
import type {
  EcpayAttemptRefundReason,
  EcpayIntegration,
} from '../db/schema/ecpay-payment-attempts.js';
import { ecpayPaymentAttempt } from '../db/schema/ecpay-payment-attempts.js';
import {
  type CancelReason,
  DEFAULT_LANGUAGE,
  type Language,
} from '../db/schema/enums.js';
import type { Invoice, InvoicePrintJob } from '../db/schema/invoices.js';
import { invoice, invoicePrintJob } from '../db/schema/invoices.js';
import type {
  OrderMode,
  OrderStatus,
  PaymentMethod,
} from '../db/schema/orders.js';
import {
  ORDER_FLOW_STATUSES,
  ORDER_TERMINAL_STATUSES,
  order,
  orderItem,
  CHECKOUT_PAYMENT_METHODS,
} from '../db/schema/orders.js';
import type { Organization } from '../db/schema/organizations.js';
import { member, organization } from '../db/schema/organizations.js';
import {
  prepaidPurchase,
  type PrepaidPlan,
} from '../db/schema/prepaid-plans.js';
import type { RefundItemSnapshot } from '../db/schema/refunds.js';
import { refund } from '../db/schema/refunds.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import { catalogItem, catalogModifier } from '../db/schema/catalog.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import { user } from '../db/schema/users.js';
import { findTableNumbers } from '../dining-tables/table-numbers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import {
  ADMIN_BOARD_COLUMN_LIMIT,
  ADMIN_BOARD_DONE_COLUMN_LIMIT,
} from '../common/constants/board.js';
import {
  PICKUP_ADVANCE_DAYS,
  PICKUP_CUTOFF_MINUTES,
  PICKUP_MINUTES_STEP,
  PICKUP_MIN_LEAD_MINUTES,
} from '../common/constants/pickup.js';
import {
  STORE_UTC_OFFSET,
  STORE_UTC_OFFSET_MS,
} from '../common/constants/timezone.js';

import { redactAuditFields } from '../attendance/attendance-audit.js';
import type { Auth } from '../auth/index.js';
import { hasTwoFactorSession } from '../auth/login-method.js';
import { isAuthorized } from '../auth/permissions.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { toLanguage } from '../common/utils/language.js';
import { currencyFormat } from '../common/utils/money.js';
import { notBanned } from '../common/utils/users.js';
import {
  buildFilterCondition,
  buildPhoneFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  IN_FLIGHT_PRINT_JOB_STATUSES,
  INVOICE_VOIDED_AT_ECPAY,
  toActiveInvoice,
  toInvoiceBuyer,
  withoutInvoiceBuyer,
  withPrintJob,
} from '../common/utils/invoices.js';
import { voidBlockerOf } from '../ecpay/utils/refund-plan.js';
import { isComingSoon } from '../common/utils/organization-opening.js';
import {
  findSpecialHours,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import { sumOrderItems } from '../common/utils/order-items.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { syncCustomerSerials } from '../customer-serials/customer-serials.js';
import {
  customerMilestone,
  type CustomerMilestone,
} from '../db/schema/customer-serials.js';
import {
  CUSTOMER_MILESTONE_EVENT,
  type CustomerMilestoneEvent,
} from '../events/customer-milestone.event.js';
import { ECPAY_PENDING_RTN_CODES } from '../ecpay/dto/return-ecpay.dto.js';
import {
  BANK_PENDING_MS,
  isChargedInSdk,
  paymentIntegrationOf,
} from '../ecpay/ecpay-payment-routes.js';
import { hasConsumerContact } from '../ecpay/services/ecpay-embedded.service.js';
import { findPaymentResolution } from '../ecpay/utils/find-payment-resolution.js';
import { hasInvoiceContact } from '../ecpay/utils/invoice-contact.js';
import {
  LOW_STOCK_REACHED_EVENT,
  type LowStockReachedEvent,
} from '../events/low-stock-reached.event.js';
import {
  ORDER_FIRED_EVENT,
  type OrderFiredEvent,
} from '../events/order-fired.event.js';
import { ORDER_PAID_EVENT } from '../events/order-paid.event.js';
import { REFERRAL_REWARD_EVENT } from '../events/referral-reward.event.js';
import { badRequestError as prepaidPlanBadRequestError } from '../prepaid-plans/prepaid-plan-errors.js';
import {
  TICKET_CURRENCY,
  assignPrepaidTickets,
  maxPrepaidSetQuantity,
  releasePrepaidTickets,
  reservePrepaidTickets,
} from '../prepaid-plans/prepaid-redemptions.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderCancelReason,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';
import {
  ORDER_UPDATED_EVENT,
  type OrderUpdatedEvent,
} from '../events/order-updated.event.js';
import {
  SHARED_CART_UPDATED_EVENT,
  type SharedCartUpdatedEvent,
} from '../events/shared-cart-updated.event.js';
import {
  InsufficientStockError,
  InventoryTransactionsService,
  type StockSource,
} from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { localize } from '../menus/menus-public.service.js';
import {
  loadSectionParents,
  loadSectionSettings,
  loadStoreModifierIds,
  sectionSetting,
} from '../menus/store-catalog-reads.js';
import { PointsService } from '../points/points.service.js';
import {
  claimSharedCartOrder,
  isReorderedFromSharedCart,
  releaseSharedCartItems,
  sharedCartOrderOf,
  type SharedCartCookies,
} from '../shared-carts/shared-carts.service.js';
import { recordPartnerOrder } from '../partners/partner-orders.js';
import { syncReferralRewards } from '../referrals/referral-rewards.js';
import { assertTabletFor } from '../tablets/assert-tablet-for.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import { type AdminOrderBoardColumnDto } from './dto/admin-order-board-response.dto.js';
import type {
  AdminOrderListItemResponseDto,
  AdminOrderResponseDto,
} from './dto/admin-order-response.dto.js';
import type {
  CreateOrderCustomerDto,
  CreateOrderDto,
} from './dto/create-order.dto.js';
import type {
  ExpectedPointsDto,
  ExpectedPointsResponseDto,
} from './dto/expected-points.dto.js';
import type { TrialAccessResponseDto } from './dto/trial-access.dto.js';
import type {
  OrderQuoteDto,
  OrderQuoteResponseDto,
} from './dto/order-quote.dto.js';
import type {
  KitchenOrderResponseDto,
  KitchenOrdersQueryDto,
  KitchenPreparationResponseDto,
} from './dto/kitchen-orders.dto.js';
import {
  ORDER_BOARD_STATUSES,
  type OrderBoardItemDto,
  type OrderBoardStatus,
} from './dto/order-board-response.dto.js';
import {
  ORDER_DATE_FILTER_FIELDS,
  ORDER_ENUM_FILTER_FIELDS,
  ORDER_NUMBER_FILTER_FIELDS,
  ORDER_STRING_FILTER_FIELDS,
  type OrderExportQueryDto,
  type OrderPaginationQueryDto,
} from './dto/order-pagination-query.dto.js';
import type {
  OrderReceiptResponseDto,
  OrderResponseDto,
  ReturnedPaymentDto,
  UserOrderResponseDto,
} from './dto/order-response.dto.js';
import type { CreatePrepaidPurchaseDto } from './dto/create-prepaid-purchase.dto.js';
import type { PaymentAvailabilityResponseDto } from './dto/payment-availability.dto.js';
import type { UserOrderPaginationQueryDto } from './dto/user-order-pagination-query.dto.js';

import {
  consumeTabletMemberGrant,
  findTabletMemberGrant,
} from '../tablets/tablet-member-grant.js';

import { isConfirmedRefund } from './counted-orders.js';
import {
  isOrderCustomer,
  isValidOrderAccessToken,
} from './order-access-token.js';
import { cancellableUntilOf } from './order-cancellation.js';
import {
  LIMITED_STOCK_PAYMENT_WINDOW_MS,
  MIN_PAYMENT_WINDOW_MS,
  PAYMENT_WINDOW_MS,
  paymentDeadlineOf,
  unpaidDeadlineOf,
} from './payment-deadline.js';
import {
  isItemPrepared,
  markPrepared,
  unmarkPrepared,
} from './order-preparation.js';
import { OrderPricingService } from './order-pricing.service.js';
import {
  eraseOrderPersonalData,
  personalDataCutoff,
} from './guest-personal-data.js';
import { isProblemAwaitingRecheck } from './problem-recheck.js';
import { verifyOrderQrSession } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';
import { orderTotalsOf } from './order-totals.js';
import { staffDiscountOf } from './staff-discount.js';
import { insertDeemedSaleInvoice, recordStaffMeals } from './staff-meals.js';
import {
  assertCanOrder,
  assertOpenForInStoreOrder,
  canPlaceTrialOrder,
} from './trial-orders.js';
import {
  findUnpaidLimitedOrder,
  isHeldByOrder,
} from './unpaid-limited-order.js';
import {
  CANCEL_UNPAID_ORDER,
  findTransition,
  getAvailableTransitions,
  type OrderTransitionRule,
  toAdminOrder,
} from './order-transitions.js';
import { ownCupItemSql } from './own-cup.js';
import {
  BOARD_AT,
  BOARD_WINDOW_MS,
  PUBLIC_BOARD_MIN_WINDOW_MS,
} from './order-board-window.js';
import {
  type CashCollector,
  cashCollectorOf,
  paymentUnavailableReason,
} from './payment-availability.js';
import { pickupHoursError } from './pickup-hours.js';
import { pointsSnapshotOf } from './points-snapshot.js';
import { orderPrepMinutes } from './prep-estimate.js';
import { OrderFiringService } from './order-firing.service.js';
import { fireAtOf, firingSet } from './order-firing.js';
import { PrepEstimateService } from './prep-estimate.service.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
  orderAlreadyPlacedError,
  unpaidLimitedOrderError,
} from './order-errors.js';
import {
  assertDriveThruAvailable,
  isDriveThruUnavailable,
} from './drive-thru.js';

const requestLang = () => toLanguage(I18nContext.current()?.lang);

const dateStamp = (at: Date = new Date()): string =>
  new Date(at.getTime() + STORE_UTC_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');

const startOfDay = (at: Date = new Date()): Date => {
  const stamp = dateStamp(at);

  return new Date(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T00:00:00${STORE_UTC_OFFSET}`,
  );
};

const DAY_MS = 24 * 60 * 60 * 1000;

const generateConfirmationNumber = (): string =>
  `ORD${dateStamp()}${randomBytes(4).toString('hex').toUpperCase()}`;

const generateMerchantTradeNo = (): string =>
  `PAY${dateStamp()}${randomBytes(4).toString('hex').toUpperCase()}`;

const PICKUP_LEAD_TOLERANCE_MS = 60 * 1000;

export const MAX_PAYMENT_ATTEMPTS_PER_ORDER = 10;

// 還在輸入卡號的付款代碼尚未送出，放回餐點會讓他付不了
const UNSENT_PAYMENT_MS = 10 * 60 * 1000;

const CANCELLED_RECHECK_DELAY_MS = DAY_MS;
const CANCELLED_RECHECK_WINDOW_MS = 7 * DAY_MS;

// 金額欄位是 numeric(10,2)，超過會在寫入時變成 500
const MAX_ORDER_AMOUNT = 99_999_999.99;

const PAYMENT_DEADLINE = sql`GREATEST(
  ${order.createdAt} + make_interval(secs => ${MIN_PAYMENT_WINDOW_MS / 1000}),
  LEAST(
    ${order.createdAt} + CASE
      WHEN ${and(
        ne(order.paymentMethod, 'Cash'),
        or(isNotNull(order.heldOfferStock), isNotNull(order.heldModifierStock)),
      )}
      THEN make_interval(secs => ${LIMITED_STOCK_PAYMENT_WINDOW_MS / 1000})
      ELSE make_interval(secs => ${PAYMENT_WINDOW_MS / 1000})
    END,
    ${order.pickupTime} - make_interval(mins => ${PICKUP_MIN_LEAD_MINUTES})
  )
)`.mapWith(order.createdAt);

// 收款後又退回待付款的現金單可能早已過了期限，不留時間會馬上被取消
const RECONCILE_DEADLINE = sql`CASE WHEN ${eq(order.paymentMethod, 'Cash')}
  THEN GREATEST(${PAYMENT_DEADLINE}, ${order.updatedAt} + make_interval(secs => ${MIN_PAYMENT_WINDOW_MS / 1000}))
  ELSE ${PAYMENT_DEADLINE}
END`.mapWith(order.createdAt);

export type PaymentResultOutcome =
  'handled' | 'held' | 'ignored' | 'refundPending' | 'unmatched';

// 預購券只有買的會員能用，帳號刪除後才到的付款不能認列，否則收了錢卻沒有人能用券
const isBuyerDeleted = ({
  prepaidPlanId,
  userId,
}: {
  prepaidPlanId: string | null;
  userId: string | null;
}): boolean => !!prepaidPlanId && !userId;

// 錢已經收了、訂單卻不能認列這筆付款的情形；其餘對不上的（例如帶券的異常訂單）維持人工確認
const unrecognizedPaymentReason = (
  current:
    | {
        merchantTradeNo: string | null;
        orderStatus: OrderStatus;
        paymentDate: Date | null;
        prepaidPlanId: string | null;
        total: string;
        tradeNo: string | null;
        userId: string | null;
      }
    | undefined,
  body: Record<string, string>,
): EcpayAttemptRefundReason | undefined => {
  if (!current) return undefined;
  if (current.paymentDate)
    return current.merchantTradeNo === body.MerchantTradeNo ||
      current.tradeNo === body.TradeNo
      ? undefined
      : 'duplicate';
  if (current.orderStatus === 'OrderCancelled' || isBuyerDeleted(current))
    return 'cancelled';
  if (
    (current.orderStatus === 'OrderPaymentDue' ||
      current.orderStatus === 'OrderProblem') &&
    Number(current.total) !== Number(body.TradeAmt)
  )
    return 'amountMismatch';

  return undefined;
};

export interface ReconcilableAttempt {
  createdAt: Date;
  failedAt: Date | null;
  integration: EcpayIntegration;
  merchantId: string | null;
  merchantTradeNo: string;
  paymentRequestedAt: Date | null;
}

export type OrderViewer = Pick<UserSession<Auth>['user'], 'id' | 'role'> & {
  hasTwoFactorSession: boolean;
};

export const toOrderViewer = (
  session: UserSession<Auth> | null,
): OrderViewer | null =>
  session && {
    id: session.user.id,
    role: session.user.role,
    hasTwoFactorSession: hasTwoFactorSession(session),
  };

const isPrepaidPlanChanged = (
  plan: Pick<PrepaidPlan, 'giftQuantity' | 'paidQuantity' | 'unitPrice'>,
  {
    giftQuantity = plan.giftQuantity,
    paidQuantity = plan.paidQuantity,
    unitPrice = plan.unitPrice,
  }: CreatePrepaidPurchaseDto,
): boolean =>
  giftQuantity !== plan.giftQuantity ||
  paidQuantity !== plan.paidQuantity ||
  Number(unitPrice) !== Number(plan.unitPrice);

const toPaymentDate = (value?: string): Date | undefined => {
  if (!value) return undefined;

  const parsed = new Date(
    `${value.replace(/\//g, '-').replace(' ', 'T')}${STORE_UTC_OFFSET}`,
  );

  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

const toAmount = (value?: string): string | undefined =>
  value !== undefined && /^\d{1,8}(\.\d{1,2})?$/.test(value)
    ? value
    : undefined;

const ORDER_RECEIPT_COLUMNS = {
  id: true,
  isTrial: true,
  mode: true,
  orderNumber: true,
  paymentMethod: true,
  paymentMethodId: true,
  orderStatus: true,
  confirmationNumber: true,
  orderDate: true,
  paymentDate: true,
  paymentDueDate: true,
  tradeNo: true,
  partySize: true,
  pickupTime: true,
  fireAt: true,
  firedAt: true,
  tableNumber: true,
  prepaidPlanId: true,
  discount: true,
  discountCode: true,
  discountCurrency: true,
  ownCupDiscount: true,
  subtotal: true,
  total: true,
  createdAt: true,
  updatedAt: true,
} as const;

const ORDER_RECEIPT_INVOICE_COLUMNS = {
  id: true,
  orderId: true,
  type: true,
  carrierType: true,
  carrierNum: true,
  email: true,
  customerIdentifier: true,
  customerName: true,
  customerAddr: true,
  donateCode: true,
  paymentStatus: true,
  status: true,
  deemedSaleAmount: true,
  invoiceNumber: true,
  invoiceDate: true,
  randomNumber: true,
  printedAt: true,
  printResetCount: true,
  createdAt: true,
  updatedAt: true,
} as const;

const PRINT_JOB_ORDER = [
  asc(eq(invoicePrintJob.status, 'cancelled')),
  desc(invoicePrintJob.createdAt),
];

const ADMIN_ORDER_RELATIONS = {
  invoices: {
    with: {
      allowances: { columns: { id: true } },
      printJobs: {
        where: or(
          inArray(invoicePrintJob.status, [...IN_FLIGHT_PRINT_JOB_STATUSES]),
          eq(invoicePrintJob.errorCode, INVOICE_VOIDED_AT_ECPAY),
        ),
        orderBy: PRINT_JOB_ORDER,
        limit: 1,
      },
    },
  },
  items: true,
  customerMilestones: {
    columns: { organizationId: true, serial: true },
    where: isNull(customerMilestone.revokedAt),
  },
} as const;

const toCustomerMilestone = ({
  organizationId,
  serial,
}: Pick<CustomerMilestone, 'organizationId' | 'serial'>) => ({
  scope: organizationId === null ? ('brand' as const) : ('store' as const),
  serial,
});

const toAdminInvoice = ({
  allowances,
  ...rest
}: Invoice & {
  allowances: { id: string }[];
  printJobs: InvoicePrintJob[];
}) => ({
  ...withPrintJob(rest),
  voidBlocker: voidBlockerOf({ allowances, invoiceDate: rest.invoiceDate }),
});

const toAdminOrderWithInvoice = <
  TOrder extends Omit<OrderResponseDto, 'invoice'> & {
    customerMilestones: Pick<CustomerMilestone, 'organizationId' | 'serial'>[];
    invoices: (Invoice & {
      allowances: { id: string }[];
      printJobs: InvoicePrintJob[];
    })[];
  },
>(
  found: TOrder,
) => {
  const { invoice: active, ...rest } = toActiveInvoice(found);

  return toAdminOrder({
    ...rest,
    customerMilestones: found.customerMilestones.map(toCustomerMilestone),
    invoice: active && toAdminInvoice(active),
  });
};

const refundedQuantitiesOf = (
  refunds: { items: RefundItemSnapshot[] | null }[],
): Map<string, number> => {
  const refundedQuantities = new Map<string, number>();
  for (const { items } of refunds)
    for (const { orderItemId, quantity } of items ?? [])
      refundedQuantities.set(
        orderItemId,
        (refundedQuantities.get(orderItemId) ?? 0) + quantity,
      );

  return refundedQuantities;
};

const ADMIN_BOARD_LEAD_MS = 24 * 60 * 60 * 1000;

export const ORDER_EXPORT_MAX_ROWS = 10_000;

const CUSTOMER_FILTER_FIELDS = new Set<string>([
  'customerName',
  'customerTelephone',
  'customerEmail',
]);

const ORDER_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  customerTelephone: 'last',
  customerEmail: 'last',
  paymentDate: 'last',
  pickupTime: 'last',
  tableNumber: 'last',
  invoiceType: 'last',
  invoiceStatus: 'last',
};

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly couponsService: CouponsService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly orderPricingService: OrderPricingService,
    private readonly orderQrService: OrderQrService,
    private readonly eventEmitter: EventEmitter2,
    private readonly menuStockService: MenuStockService,
    private readonly prepEstimateService: PrepEstimateService,
    private readonly pointsService: PointsService,
    private readonly orderFiringService: OrderFiringService,
  ) {}

  private async insufficientStockError(
    source: StockSource,
  ): Promise<BadRequestException> {
    const [found] =
      'menuItemId' in source
        ? await this.db
            .select({ name: catalogItem.name })
            .from(menuItem)
            .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
            .where(eq(menuItem.id, source.menuItemId))
        : await this.db
            .select({ name: catalogModifier.displayName })
            .from(catalogModifier)
            .where(eq(catalogModifier.id, source.modifierId));

    return badRequestError(
      'menuItemId' in source
        ? 'menuItemInsufficientStock'
        : 'modifierInsufficientStock',
      {
        name: localize(found?.name, requestLang()),
      },
    );
  }

  private async getOrgBySlug(slug: string) {
    const org = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
    });
    if (!org) throw organizationNotFoundError();
    return org;
  }

  private async findOrderByIdempotencyKey(
    db: Pick<DrizzleDB, 'query'>,
    sellerId: string,
    idempotencyKey: string,
    fingerprint: string,
  ) {
    const existing = await db.query.order.findFirst({
      where: and(
        eq(order.sellerId, sellerId),
        eq(order.idempotencyKey, idempotencyKey),
      ),
      columns: {
        id: true,
        idempotencyFingerprint: true,
        orderStatus: true,
        prepaidPlanId: true,
      },
    });
    if (
      existing?.idempotencyFingerprint &&
      existing.idempotencyFingerprint !== fingerprint
    ) {
      // 已取消的訂單與還沒付款的購券不會多收錢，直接再送出一次就好
      if (
        existing.prepaidPlanId ||
        ORDER_TERMINAL_STATUSES.some(
          (status) => status === existing.orderStatus,
        )
      )
        throw conflictError('idempotencyConflict');
      throw orderAlreadyPlacedError(existing.id);
    }
    return existing;
  }

  // 改過購物車會換一把鍵，要另外確認上一次沒收到回應的那張有沒有成立
  private async assertUnconfirmedNotPlaced(
    db: Pick<DrizzleDB, 'query'>,
    sellerId: string,
    unconfirmedIdempotencyKey: string | undefined,
  ): Promise<void> {
    if (!unconfirmedIdempotencyKey) return;

    const placed = await db.query.order.findFirst({
      where: and(
        eq(order.sellerId, sellerId),
        eq(order.idempotencyKey, unconfirmedIdempotencyKey),
        notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
      ),
      columns: { id: true },
    });
    if (placed) throw orderAlreadyPlacedError(placed.id);
  }

  private async findOrderReceipt(
    sellerId: string,
    orderId: string,
    memberId: string | null = null,
  ): Promise<OrderReceiptResponseDto> {
    const row = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, sellerId)),
      columns: {
        ...ORDER_RECEIPT_COLUMNS,
        heldModifierStock: true,
        heldOfferStock: true,
        sharedCartId: true,
        tabletDeviceId: true,
        userId: true,
      },
      with: {
        invoices: { columns: ORDER_RECEIPT_INVOICE_COLUMNS },
        items: true,
      },
    });
    if (!row) throw notFoundError('orderNotFound');

    const {
      heldModifierStock: _heldModifierStock,
      heldOfferStock: _heldOfferStock,
      sharedCartId,
      tabletDeviceId,
      userId,
      ...rest
    } = row;
    const isBuyer = !!memberId && userId === memberId;
    const found =
      tabletDeviceId && isBuyer
        ? { ...rest, invoices: rest.invoices.map(withoutInvoiceBuyer) }
        : rest;

    const [
      cashCollector,
      expectedPoints,
      ownCupOrderIds,
      refundSummaries,
      returnedPayments,
    ] = await Promise.all([
      found.paymentMethod === 'Cash' ? this.findCashCollector(sellerId) : null,
      this.pointsService.expectedPoints([found.id]),
      this.ownCupOrderIdsOf([found.id]),
      this.findRefundSummaries([found.id]),
      this.findReturnedPayments([found.id]),
    ]);

    const refunds = refundSummaries.get(found.id);

    return {
      ...toActiveInvoice(found),
      cancellableUntil: refunds ? null : cancellableUntilOf(row),
      cancellationPending: refunds?.cancellationPending ?? false,
      cashCollector,
      customerProvidedCup: ownCupOrderIds.has(found.id),
      // 平板訂單填的 email 是不是會員，只有會員本人看得出來
      expectedPoints:
        tabletDeviceId && !isBuyer
          ? null
          : (expectedPoints.get(found.id) ?? null),
      isSharedCart: !!sharedCartId,
      paymentDeadline: unpaidDeadlineOf(row),
      paymentIntegration: paymentIntegrationOf(found.paymentMethod),
      refundedAmount: refunds?.refundedAmount ?? '0.00',
      returnedPayments: returnedPayments.get(found.id) ?? [],
    };
  }

  private async findRefundSummaries(
    orderIds: string[],
  ): Promise<
    Map<string, { cancellationPending: boolean; refundedAmount: string }>
  > {
    if (!orderIds.length) return new Map();

    const rows = await this.db
      .select({
        cancellationPending: sql<boolean>`coalesce(bool_or(${and(
          eq(refund.reasonCode, 'customerSelfCancelled'),
          isNull(order.prepaidPlanId),
          ne(refund.status, 'settled'),
        )}), false)`,
        orderId: refund.orderId,
        refundedAmount: sql<string>`coalesce(sum(${refund.amount}) filter (where ${isConfirmedRefund}), 0.00)`,
      })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .where(inArray(refund.orderId, orderIds))
      .groupBy(refund.orderId);

    return new Map(rows.map(({ orderId, ...summary }) => [orderId, summary]));
  }

  private async findReturnedPayments(
    orderIds: string[],
  ): Promise<Map<string, ReturnedPaymentDto[]>> {
    if (!orderIds.length) return new Map();

    const rows = await this.db
      .select({
        amount: ecpayPaymentAttempt.paidAmount,
        orderId: ecpayPaymentAttempt.orderId,
        reason: ecpayPaymentAttempt.refundReason,
        refundedAt: ecpayPaymentAttempt.refundedAt,
      })
      .from(ecpayPaymentAttempt)
      .where(
        and(
          inArray(ecpayPaymentAttempt.orderId, orderIds),
          isNotNull(ecpayPaymentAttempt.refundStatus),
        ),
      )
      .orderBy(asc(ecpayPaymentAttempt.paidAt));

    const returned = new Map<string, ReturnedPaymentDto[]>();
    for (const { amount, orderId, reason, refundedAt } of rows)
      if (amount && reason)
        returned.set(orderId, [
          ...(returned.get(orderId) ?? []),
          { amount, reason, refundedAt },
        ]);

    return returned;
  }

  async quote(
    organizationSlug: string,
    { items, memberGrantId, mode, pickupTime }: OrderQuoteDto,
    userId: string | null,
    tablet: PairedTablet | null = null,
    canSignMeals = false,
  ): Promise<OrderQuoteResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    if (tablet && memberGrantId) assertTabletFor(tablet, org.id, 'order');
    const memberGrant = memberGrantId
      ? await findTabletMemberGrant(this.db, tablet?.id, memberGrantId, {
          items,
          mode,
        })
      : null;
    return this.orderPricingService.quoteOrderItems(
      org.id,
      items,
      mode,
      memberGrant?.userId ?? userId,
      // 在平板用會員身分下單沒有員工折扣
      {
        staffContext: memberGrant
          ? null
          : {
              canSignMeals,
              pickupTime: pickupTime ? new Date(pickupTime) : null,
            },
      },
    );
  }

  async findTrialAccess(
    organizationSlug: string,
    userId: string | null,
    tablet: PairedTablet | null,
  ): Promise<TrialAccessResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);

    return {
      allowed: await canPlaceTrialOrder(this.db, org, {
        isTablet:
          tablet?.organizationId === org.id && tablet.purpose === 'order',
        userId,
      }),
    };
  }

  async estimatePoints(
    organizationSlug: string,
    dto: ExpectedPointsDto,
    userId: string | null,
  ): Promise<ExpectedPointsResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    if (isComingSoon(org, new Date())) return { expectedPoints: 0 };

    const items = await this.orderPricingService.resolveOrderItems(
      org.id,
      dto.items,
      dto.mode,
      null,
      null,
      // 估的是登入會員可得的點數，還沒登入的人也用會員價算
      { isMember: true },
    );
    if (
      !dto.discountCode &&
      (await staffDiscountOf(this.db, org.id, userId, items))
    )
      return { expectedPoints: 0 };

    // 無效優惠碼當作沒折扣，否則這個不限流的端點會變成猜優惠碼的入口
    const applied = dto.discountCode
      ? await this.couponsService
          .getApplicableCoupon(org.id, dto.discountCode, items, userId)
          .catch((error: unknown) => {
            if (error instanceof BadRequestException) return null;
            throw error;
          })
      : null;
    const { discount, prepaidValue } = orderTotalsOf(
      items,
      await assignPrepaidTickets(this.db, org.id, userId, items),
      applied,
    );

    return {
      expectedPoints: this.pointsService.estimatePoints(
        sumOrderItems(items) + prepaidValue,
        discount,
        org.currency,
      ),
    };
  }

  async findPaymentMethods(
    organizationSlug: string,
    context: { isTablet: boolean; mode: OrderMode },
  ): Promise<PaymentAvailabilityResponseDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    const [cashCollector, { source }] = await Promise.all([
      this.findCashCollector(org.id),
      findPaymentResolution(this.db, org.id),
    ]);

    return CHECKOUT_PAYMENT_METHODS.map((paymentMethod) => ({
      paymentMethod,
      unavailableReason: paymentUnavailableReason(paymentMethod, {
        ...context,
        cashCollector,
        onlinePaymentAvailable: source !== null,
      }),
    }));
  }

  private async findCashCollector(
    organizationId: string,
  ): Promise<CashCollector | null> {
    const collectors = await this.findCashCollectors([organizationId]);

    return collectors.get(organizationId) ?? null;
  }

  private async findCashCollectors(
    organizationIds: string[],
  ): Promise<Map<string, CashCollector | null>> {
    if (!organizationIds.length) return new Map();

    const devices = await this.db.query.cashDevice.findMany({
      columns: { organizationId: true, status: true },
      where: inArray(cashDevice.organizationId, organizationIds),
    });

    return new Map(
      organizationIds.map((id) => [
        id,
        cashCollectorOf(
          devices
            .filter(({ organizationId }) => organizationId === id)
            .map(({ status }) => status),
        ),
      ]),
    );
  }

  private async resolvePickupTime(
    org: Organization,
    value?: string,
  ): Promise<Date> {
    if (!value) throw badRequestError('pickupTimeInvalid');

    const pickupTime = new Date(value);

    if (pickupTime.getTime() % (PICKUP_MINUTES_STEP * 60 * 1000) !== 0)
      throw badRequestError('pickupTimeInvalid');

    const advanceLimit =
      startOfDay().getTime() + (PICKUP_ADVANCE_DAYS + 1) * DAY_MS;
    if (pickupTime.getTime() >= advanceLimit)
      throw badRequestError('pickupTooFarAhead');

    const specialHours = await findSpecialHours(
      this.db,
      org.id,
      new Date(pickupTime.getTime() - DAY_MS),
      new Date(pickupTime.getTime() + PICKUP_CUTOFF_MINUTES * 60_000 + DAY_MS),
    );

    const hoursError = pickupHoursError(
      openingCalendar(org.openingHours, specialHours),
      pickupTime,
    );
    if (hoursError) throw badRequestError(hoursError);

    return pickupTime;
  }

  async createOrder(
    organizationSlug: string,
    dto: CreateOrderDto,
    userId: string | null,
    locale: Language,
    idempotencyKey: string | null,
    qrSessionValue?: string,
    sharedCartCookies?: SharedCartCookies,
    tablet: PairedTablet | null = null,
    mealSigner: { ipAddress: string | null } | null = null,
  ): Promise<OrderReceiptResponseDto> {
    if (
      paymentIntegrationOf(dto.payment) === 'embedded' &&
      !hasConsumerContact(dto.customer)
    )
      throw badRequestError('paymentContactRequired');
    if (!hasInvoiceContact(dto.customer))
      throw badRequestError('contactRequired');

    const isDineIn = dto.mode === 'dineIn';
    const isPickup = dto.mode === 'pickup';

    if (!isPickup && dto.pickupTime)
      throw badRequestError('pickupTimeUnavailableForMode');

    const org = await this.getOrgBySlug(organizationSlug);

    const isOpenTable =
      isDineIn &&
      !!dto.tableNumber &&
      (await findTableNumbers(this.db, org.id)).includes(dto.tableNumber);

    if (tablet) {
      assertTabletFor(tablet, org.id, 'order');
      if (!isDineIn && dto.mode !== 'counter')
        throw badRequestError('modeUnavailableOnTablet');
      if (isDineIn && !isOpenTable)
        throw badRequestError('tableNumberOutOfRange');
    }

    const qrSecret = await this.orderQrService.secretOf(org.id);
    const qrSession = verifyOrderQrSession(org.id, qrSecret, qrSessionValue);
    const hasQrSession = qrSession?.mode === dto.mode;

    if (
      !tablet &&
      isDineIn &&
      (!hasQrSession ||
        qrSession.tableNumber !== dto.tableNumber ||
        !isOpenTable)
    )
      throw badRequestError('invalidTable');

    if (
      !tablet &&
      (dto.mode === 'counter' || dto.mode === 'driveThru') &&
      !hasQrSession
    )
      throw badRequestError('inStoreQrCodeRequired');

    const { expectedTotal, unconfirmedIdempotencyKey, ...requested } = dto;
    // 沒收到回應的訂單重送時，畫面上的金額可能已經更新，仍要認得是同一張
    const idempotencyFingerprint = idempotencyKey
      ? createHash('sha256').update(JSON.stringify(requested)).digest('hex')
      : null;

    const replayed =
      idempotencyKey && idempotencyFingerprint
        ? await this.findOrderByIdempotencyKey(
            this.db,
            org.id,
            idempotencyKey,
            idempotencyFingerprint,
          )
        : null;
    if (replayed) return this.findOrderReceipt(org.id, replayed.id);

    await this.assertUnconfirmedNotPlaced(
      this.db,
      org.id,
      unconfirmedIdempotencyKey,
    );

    assertDriveThruAvailable(org, dto.mode);

    const { isTrial } = await assertCanOrder(this.db, org, {
      isTablet: !!tablet,
      userId,
    });
    if (!isPickup && !isTrial)
      await assertOpenForInStoreOrder(this.db, org, {
        isTablet: !!tablet,
        userId,
      });

    const unavailableReason = paymentUnavailableReason(dto.payment, {
      cashCollector:
        dto.payment === 'Cash' ? await this.findCashCollector(org.id) : null,
      isTablet: !!tablet,
      mode: dto.mode,
      onlinePaymentAvailable:
        dto.payment !== 'Cash' &&
        (await findPaymentResolution(this.db, org.id)).source !== null,
    });
    if (unavailableReason) throw badRequestError(unavailableReason);

    const memberGrant = dto.memberGrantId
      ? await findTabletMemberGrant(this.db, tablet?.id, dto.memberGrantId, {
          items: dto.items ?? [],
          mode: dto.mode,
        })
      : null;
    const memberId = memberGrant?.userId ?? userId;

    const pickupTime = isPickup
      ? await this.resolvePickupTime(org, dto.pickupTime)
      : null;

    const sharedCartOrder = dto.sharedCart
      ? await sharedCartOrderOf(
          this.db,
          org.id,
          qrSecret,
          sharedCartCookies,
          dto.mode,
        )
      : null;

    await this.menuStockService.resetDailyLimits(org.id);

    const requestedItems = await this.orderPricingService.resolveOrderItems(
      org.id,
      sharedCartOrder?.items ?? dto.items ?? [],
      dto.mode,
      pickupTime ?? new Date(),
      memberId,
    );

    let prepMinutes = 0;
    if (pickupTime) {
      prepMinutes = await this.prepEstimateService.prepMinutesWith(
        org.id,
        orderPrepMinutes(requestedItems.map((i) => i.leadTimeMinutes)),
      );
      if (
        pickupTime.getTime() <
        Date.now() + prepMinutes * 60 * 1000 - PICKUP_LEAD_TOLERANCE_MS
      )
        throw badRequestError('pickupTooSoon');
    }

    const applied = dto.discountCode
      ? await this.couponsService.getApplicableCoupon(
          org.id,
          dto.discountCode,
          requestedItems,
          memberId,
        )
      : null;
    const staffDiscount =
      dto.discountCode || sharedCartOrder
        ? null
        : await staffDiscountOf(this.db, org.id, userId, requestedItems, {
            canSignMeals: !!mealSigner,
            pickupTime,
          });
    const orderItemsData = staffDiscount?.items ?? requestedItems;
    const subtotal = Math.round(sumOrderItems(orderItemsData));
    if (subtotal > MAX_ORDER_AMOUNT)
      throw badRequestError('orderTotalTooLarge');
    const {
      discount,
      itemDiscounts,
      ownCupDiscount,
      prepaidValue,
      tickets,
      total,
    } = orderTotalsOf(
      orderItemsData,
      await assignPrepaidTickets(this.db, org.id, memberId, orderItemsData),
      applied ?? staffDiscount,
    );

    const buyerId =
      memberId ??
      (tablet && dto.customer.email
        ? await this.findVerifiedMemberId(dto.customer.email)
        : null);

    const pointsSnapshot = pointsSnapshotOf(org.currency);
    const orderId = randomUUID();
    const confirmationNumber = generateConfirmationNumber();

    let lowStock: LowStockReachedEvent['ingredients'] = [];
    let offerStockChanged = false;
    const result = await this.db
      .transaction(async (tx) => {
        await this.lockOrganization(tx, org.id);

        const duplicate =
          idempotencyKey && idempotencyFingerprint
            ? await this.findOrderByIdempotencyKey(
                tx,
                org.id,
                idempotencyKey,
                idempotencyFingerprint,
              )
            : null;
        if (duplicate) return duplicate;

        await this.assertUnconfirmedNotPlaced(
          tx,
          org.id,
          unconfirmedIdempotencyKey,
        );

        if (expectedTotal !== undefined && Number(expectedTotal) !== total)
          throw conflictError('orderTotalChanged', {
            total: currencyFormat(requestLang(), org.currency).format(total),
          });

        if (memberGrant) await consumeTabletMemberGrant(tx, memberGrant.id);

        if (memberId)
          await this.orderPricingService.assertMemberEligibleQuantities(
            tx,
            org.id,
            orderItemsData,
            memberId,
          );

        const now = new Date();
        const [created] = await tx
          .insert(order)
          .values({
            id: orderId,
            sellerId: org.id,
            idempotencyKey,
            idempotencyFingerprint,
            isTrial,
            mode: dto.mode,
            orderNumber: await this.nextOrderNumber(tx, org.id, pickupTime),
            customer: dto.customer,
            locale,
            paymentMethod: dto.payment,
            orderStatus: 'OrderPaymentDue',
            confirmationNumber,
            prepaidValue: prepaidValue.toFixed(2),
            subtotal: subtotal.toFixed(2),
            userId: buyerId,
            partySize: isDineIn ? dto.partySize : null,
            pickupTime,
            sharedCartId: sharedCartOrder?.sharedCartId ?? null,
            staffEmployeeId: staffDiscount?.employeeId ?? null,
            tableNumber: isDineIn ? dto.tableNumber : null,
            tabletDeviceId: tablet?.id ?? null,
            ...(discount > 0 && {
              discount: discount.toFixed(2),
              discountCurrency: org.currency,
            }),
            ...(applied && {
              couponId: applied.coupon.id,
              discountCode: applied.coupon.code,
            }),
            ...(ownCupDiscount > 0 && {
              ownCupDiscount: ownCupDiscount.toFixed(2),
            }),
            ...(total <= 0 && {
              orderStatus: 'OrderProcessing' as const,
              paymentDate: now,
              pointsSettledAt: new Date(),
              ...pointsSnapshot,
              ...firingSet(fireAtOf(pickupTime, prepMinutes, now), now),
            }),
          })
          .returning();

        if (sharedCartOrder)
          await claimSharedCartOrder(tx, sharedCartOrder, orderId);

        if (applied)
          await this.couponsService.redeem(tx, {
            coupon: applied.coupon,
            orderId,
            userCouponId: applied.userCouponId,
            userId: memberId,
          });
        if (applied && memberId && !isTrial)
          await recordPartnerOrder(tx, {
            coupon: applied.coupon,
            orderId,
            userId: memberId,
          });

        const items = await tx
          .insert(orderItem)
          .values(
            orderItemsData.map((i, index) => ({
              id: i.id,
              addOns: i.addOns,
              cupSeal: i.cupSeal,
              discount: itemDiscounts[index].toFixed(2),
              menuItemId: i.menuItemId,
              catalogItemId: i.catalogItemId,
              menuItemName: i.menuItemName,
              modifiers: i.modifiers,
              orderId,
              orderQuantity: i.orderQuantity,
              prepaidUnitPrice: i.prepaidUnitPrice,
              priceCurrency: i.priceCurrency,
              promotions: i.promotions.length ? i.promotions : null,
              staffBenefit: i.staffBenefit,
              staffBenefitUnitPrice: i.staffBenefitUnitPrice,
              treatDiscount: applied?.treatBuyerTaxId
                ? applied.itemDiscounts[index].toFixed(2)
                : null,
              servingTemperatureLevel: i.servingTemperatureLevel,
              sweetnessLevel: i.sweetnessLevel,
              unitPrice: i.unitPrice,
              ...sharedCartOrder?.participants[index],
            })),
          )
          .returning();

        await reservePrepaidTickets(tx, tickets, orderItemsData);
        // 沒有要付的錢就不會有付款事件
        if (total <= 0 && prepaidValue > 0)
          await this.pointsService.earnForOrder(tx, orderId);

        if (staffDiscount?.mealClaim)
          await recordStaffMeals(tx, {
            available: staffDiscount.availableBenefits,
            buyerName: org.name,
            claim: staffDiscount.mealClaim,
            employeeId: staffDiscount.employeeId,
            ipAddress: mealSigner?.ipAddress ?? null,
            items: orderItemsData,
            orderId,
          });

        if (applied?.treatBuyerTaxId)
          await insertDeemedSaleInvoice(tx, {
            buyerName: org.name,
            buyerTaxId: applied.treatBuyerTaxId,
            items,
            orderId,
          });

        const unpaidLimitedOrder =
          isPickup && total > 0
            ? await findUnpaidLimitedOrder(tx, created)
            : null;
        ({ lowStock, offerStockChanged } =
          await this.inventoryTransactionsService
            .consume(orderId, tx, { enforceStock: true })
            .catch(async (error: unknown) => {
              if (
                unpaidLimitedOrder &&
                error instanceof InsufficientStockError &&
                (await isHeldByOrder(tx, unpaidLimitedOrder.id, error.source))
              )
                throw unpaidLimitedOrderError(
                  unpaidLimitedOrder,
                  requestLang(),
                );
              throw error;
            }));
        if (unpaidLimitedOrder && offerStockChanged)
          throw unpaidLimitedOrderError(unpaidLimitedOrder, requestLang());

        const [createdInvoice] =
          total > 0
            ? await tx
                .insert(invoice)
                .values({
                  id: randomUUID(),
                  orderId,
                  email: dto.invoice.email,
                  ...toInvoiceBuyer(dto.invoice),
                })
                .returning()
            : [null];

        return { ...created, invoice: createdInvoice, items };
      })
      .catch(async (error: unknown) => {
        if (error instanceof InsufficientStockError)
          throw await this.insufficientStockError(error.source);
        throw error;
      });

    if (result.id === orderId) {
      void this.menuStockService.refresh(org.id, offerStockChanged);

      this.eventEmitter.emit(ORDER_STATUS_UPDATED_EVENT, {
        orderId: result.id,
        orderStatus: result.orderStatus,
        organizationId: org.id,
      });
      // 沒有要付的錢就不會有付款事件，視為銷售的發票由這裡觸發開立
      if ((staffDiscount?.mealClaim || applied?.treatBuyerTaxId) && total <= 0)
        this.eventEmitter.emit(ORDER_PAID_EVENT, { orderId: result.id });
      if (sharedCartOrder)
        this.eventEmitter.emit(SHARED_CART_UPDATED_EVENT, {
          sharedCartId: sharedCartOrder.sharedCartId,
        } satisfies SharedCartUpdatedEvent);
    }

    if (lowStock.length)
      this.eventEmitter.emit(LOW_STOCK_REACHED_EVENT, {
        organizationId: org.id,
        ingredients: lowStock,
      } satisfies LowStockReachedEvent);

    return this.findOrderReceipt(org.id, result.id);
  }

  private async findVerifiedMemberId(email: string): Promise<string | null> {
    const [found] = await this.db
      .select({ id: user.id })
      .from(user)
      .where(
        and(
          eq(user.email, email.toLowerCase()),
          eq(user.emailVerified, true),
          notBanned(new Date()),
        ),
      );
    return found?.id ?? null;
  }

  // Supavisor 的 transaction mode 會忽略連線參數、不保留 SET，逾時只能在 transaction 內設
  // https://supabase.com/docs/guides/database/connecting-to-postgres#transaction-mode-limitations
  private async lockOrganization(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
    organizationId: string,
  ): Promise<void> {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('no key update');
  }

  // 要在鎖住門市列的 transaction 內呼叫，兩張訂單才不會拿到同一號
  private async nextOrderNumber(
    tx: Pick<DrizzleDB, 'select'>,
    organizationId: string,
    pickupTime: Date | null,
  ): Promise<string> {
    const pickupDayStart = startOfDay(pickupTime ?? undefined);
    const [{ value: pickupDayCount }] = await tx
      .select({ value: count() })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          gte(BOARD_AT, utcTimestampParam(pickupDayStart)),
          lt(
            BOARD_AT,
            utcTimestampParam(new Date(pickupDayStart.getTime() + DAY_MS)),
          ),
        ),
      );

    return String(pickupDayCount + 1);
  }

  async createPrepaidPurchase(
    organizationId: string,
    plan: Pick<
      PrepaidPlan,
      'giftQuantity' | 'id' | 'name' | 'paidQuantity' | 'unitPrice'
    >,
    dto: CreatePrepaidPurchaseDto,
    userId: string,
    locale: Language,
    idempotencyKey: string | null,
  ): Promise<OrderReceiptResponseDto> {
    if (!hasConsumerContact(dto.customer))
      throw badRequestError('paymentContactRequired');

    const idempotencyFingerprint = idempotencyKey
      ? createHash('sha256')
          .update(JSON.stringify({ prepaidPlanId: plan.id, ...dto }))
          .digest('hex')
      : null;

    const created = await this.db.transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);

      const duplicate =
        idempotencyKey && idempotencyFingerprint
          ? await this.findOrderByIdempotencyKey(
              tx,
              organizationId,
              idempotencyKey,
              idempotencyFingerprint,
            )
          : null;
      if (duplicate) return { id: duplicate.id, isNew: false };
      if (isPrepaidPlanChanged(plan, dto))
        throw prepaidPlanBadRequestError('planChanged', {
          giftQuantity: plan.giftQuantity,
          paidQuantity: plan.paidQuantity,
          unitPrice: currencyFormat(locale, TICKET_CURRENCY).format(
            Number(plan.unitPrice),
          ),
        });

      const { setQuantity = 1 } = dto;
      const maxSetQuantity = maxPrepaidSetQuantity(plan.paidQuantity);
      if (setQuantity > maxSetQuantity)
        throw prepaidPlanBadRequestError('setQuantityExceeded', {
          max: maxSetQuantity,
        });
      const paidQuantity = plan.paidQuantity * setQuantity;

      const orderId = randomUUID();
      await tx.insert(order).values({
        id: orderId,
        sellerId: organizationId,
        idempotencyKey,
        idempotencyFingerprint,
        mode: 'pickup',
        orderNumber: await this.nextOrderNumber(tx, organizationId, null),
        customer: dto.customer,
        locale,
        // 綠界只能用信用卡一次付清的交易發行票券
        paymentMethod: 'Credit',
        orderStatus: 'OrderPaymentDue',
        confirmationNumber: generateConfirmationNumber(),
        prepaidPlanId: plan.id,
        subtotal: (paidQuantity * Number(plan.unitPrice)).toFixed(2),
        userId,
      });
      await tx.insert(orderItem).values({
        id: randomUUID(),
        discount: '0.00',
        menuItemId: plan.id,
        menuItemName:
          plan.name[DEFAULT_LANGUAGE] ||
          Object.values(plan.name).find(Boolean) ||
          '',
        orderId,
        orderQuantity: paidQuantity,
        unitPrice: plan.unitPrice,
      });
      await tx.insert(prepaidPurchase).values({
        orderId,
        setQuantity,
        giftQuantity: plan.giftQuantity * setQuantity,
      });
      await tx.insert(invoice).values({
        id: randomUUID(),
        orderId,
        email: dto.invoice.email,
        ...toInvoiceBuyer(dto.invoice),
      });

      return { id: orderId, isNew: true };
    });

    if (created.isNew)
      this.eventEmitter.emit(ORDER_STATUS_UPDATED_EVENT, {
        orderId: created.id,
        orderStatus: 'OrderPaymentDue',
        organizationId,
      });

    return this.findOrderReceipt(organizationId, created.id);
  }

  async listOrders(
    organizationSlug: string,
    query: OrderPaginationQueryDto = {},
  ): Promise<{ data: AdminOrderListItemResponseDto[]; total: number }> {
    const org = await this.getOrgBySlug(organizationSlug);
    const { limit = 10, offset = 0 } = query;
    const { orderBy, where } = this.listQuery(org.id, query);

    const [data, [{ total }]] = await Promise.all([
      this.db.query.order.findMany({
        where,
        orderBy,
        limit,
        offset,
        with: ADMIN_ORDER_RELATIONS,
      }),
      this.db.select({ total: count() }).from(order).where(where),
    ]);

    const refundSummaries = await this.findRefundSummaries(
      data.map(({ id }) => id),
    );

    return {
      data: data.map((found) => ({
        ...toAdminOrderWithInvoice(found),
        refundedAmount: refundSummaries.get(found.id)?.refundedAmount ?? '0.00',
      })),
      total,
    };
  }

  async exportOrders(
    organizationSlug: string,
    query: OrderExportQueryDto,
    actor: { id: string; name: string; email: string },
  ) {
    const org = await this.getOrgBySlug(organizationSlug);
    const { orderBy, where } = this.listQuery(org.id, query);
    const rows = await this.db.query.order.findMany({
      where,
      orderBy,
      columns: {
        id: true,
        confirmationNumber: true,
        orderNumber: true,
        createdAt: true,
        mode: true,
        tableNumber: true,
        orderStatus: true,
        paymentMethod: true,
        paymentDate: true,
        pickupTime: true,
        subtotal: true,
        discount: true,
        total: true,
        customer: true,
      },
      limit: ORDER_EXPORT_MAX_ROWS + 1,
    });
    if (rows.length > ORDER_EXPORT_MAX_ROWS)
      throw badRequestError('orderExportTooLarge', {
        max: ORDER_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    const refundSummaries = await this.findRefundSummaries(
      rows.map(({ id }) => id),
    );

    await this.db.insert(auditLog).values({
      id: randomUUID(),
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      organizationId: org.id,
      resource: 'order',
      resourceId: org.id,
      resourceLabel: org.name,
      ancestorIds: [],
      action: 'export',
      changes: Object.fromEntries(
        Object.entries({
          ...redactAuditFields(
            Object.fromEntries(Object.entries(query)),
            new Set([
              'quickFilterValue',
              ...(query.filterField &&
              CUSTOMER_FILTER_FIELDS.has(query.filterField)
                ? ['filterValue']
                : []),
            ]),
          ),
          rowCount: rows.length,
        })
          .filter(([, value]) => value !== undefined)
          .map(([field, value]) => [field, { before: null, after: value }]),
      ),
    });

    return rows.map(({ id, ...row }) => ({
      ...row,
      refundedAmount: refundSummaries.get(id)?.refundedAmount ?? '0.00',
    }));
  }

  private listQuery(organizationId: string, query: OrderExportQueryDto) {
    const {
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const orderFieldMap: Record<string, Column | SQL> = {
      orderNumber: order.orderNumber,
      confirmationNumber: order.confirmationNumber,
      customerName: sql`${order.customer}->>'name'`,
      customerTelephone: sql`${order.customer}->>'telephone'`,
      customerEmail: sql`${order.customer}->>'email'`,
      mode: sql`${order.mode}::text`,
      paymentMethod: sql`${order.paymentMethod}::text`,
      orderStatus: sql`${order.orderStatus}::text`,
      paymentDate: order.paymentDate,
      pickupTime: order.pickupTime,
      createdAt: order.createdAt,
      tableNumber: order.tableNumber,
      total: order.total,
      invoiceType: sql`(select i.type::text from ${invoice} i where i.order_id = ${order.id} and i.status <> 'voided')`,
      invoiceStatus: sql`(select i.status::text from ${invoice} i where i.order_id = ${order.id} and i.status <> 'voided')`,
    };

    const orderSortMap: Record<string, Column | SQL> = {
      ...orderFieldMap,
      customerTelephone: sql`NULLIF(${orderFieldMap.customerTelephone}, '')`,
      customerEmail: sql`NULLIF(${orderFieldMap.customerEmail}, '')`,
    };

    const orderBy: SQL[] =
      sortBy === 'orderNumber'
        ? [
            orderByDirection(sql`length(${order.orderNumber})`, sortDirection),
            orderByDirection(order.orderNumber, sortDirection),
            desc(order.createdAt),
            desc(order.id),
          ]
        : sortBy
          ? [
              orderByDirection(
                orderSortMap[sortBy],
                sortDirection,
                ORDER_SORT_NULLS[sortBy],
              ),
              desc(order.createdAt),
              desc(order.id),
            ]
          : [desc(order.createdAt), desc(order.id)];

    const where = and(
      eq(order.sellerId, organizationId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            orderFieldMap,
            ORDER_STRING_FILTER_FIELDS,
            ORDER_DATE_FILTER_FIELDS,
            ORDER_ENUM_FILTER_FIELDS,
            ORDER_NUMBER_FILTER_FIELDS,
            [],
            [],
            [],
            [],
            ['customerTelephone'],
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: ORDER_ENUM_FILTER_FIELDS,
        fieldMap: orderFieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(order.orderNumber, `%${escapeLike(value)}%`),
          ilike(sql`${order.confirmationNumber}`, `%${escapeLike(value)}%`),
          ilike(sql`${order.customer}->>'name'`, `%${escapeLike(value)}%`),
          buildPhoneFilterCondition(
            orderFieldMap.customerTelephone,
            'contains',
            value,
          ),
          ilike(sql`${order.customer}->>'email'`, `%${escapeLike(value)}%`),
          ilike(sql`${order.tableNumber}::text`, `%${escapeLike(value)}%`),
          ilike(localTimeText(order.paymentDate), `%${escapeLike(value)}%`),
          ilike(localTimeText(order.pickupTime), `%${escapeLike(value)}%`),
          ilike(localTimeText(order.createdAt), `%${escapeLike(value)}%`),
          ilike(sql`${order.total}::text`, `%${escapeLike(value)}%`),
        ],
      }),
    );

    return { orderBy, where };
  }

  async listUserOrders(
    userId: string,
    query: UserOrderPaginationQueryDto = {},
  ): Promise<{ data: UserOrderResponseDto[]; total: number }> {
    const { limit = 10, offset = 0 } = query;

    const where = eq(order.userId, userId);

    const [data, [{ total }]] = await Promise.all([
      this.db.query.order.findMany({
        where,
        orderBy: [desc(order.createdAt), desc(order.id)],
        limit,
        offset,
        columns: {
          ...ORDER_RECEIPT_COLUMNS,
          heldModifierStock: true,
          heldOfferStock: true,
          sharedCartId: true,
          tabletDeviceId: true,
        },
        with: {
          invoices: { columns: ORDER_RECEIPT_INVOICE_COLUMNS },
          items: true,
          seller: {
            columns: {
              id: true,
              name: true,
              slug: true,
              logo: true,
              addressCountry: true,
            },
          },
        },
      }),
      this.db.select({ total: count() }).from(order).where(where),
    ]);

    const orderIds = data.map(({ id }) => id);
    const cashSellerIds = [
      ...new Set(
        data
          .filter(({ paymentMethod }) => paymentMethod === 'Cash')
          .map(({ seller }) => seller.id),
      ),
    ];
    const [
      cashCollectors,
      expectedPoints,
      ownCupOrderIds,
      refundSummaries,
      returnedPayments,
    ] = await Promise.all([
      this.findCashCollectors(cashSellerIds),
      this.pointsService.expectedPoints(orderIds),
      this.ownCupOrderIdsOf(orderIds),
      this.findRefundSummaries(orderIds),
      this.findReturnedPayments(orderIds),
    ]);

    return {
      data: data.map((row) => {
        const {
          heldModifierStock: _heldModifierStock,
          heldOfferStock: _heldOfferStock,
          sharedCartId,
          tabletDeviceId,
          ...found
        } = row;

        return {
          ...toActiveInvoice(
            tabletDeviceId
              ? { ...found, invoices: found.invoices.map(withoutInvoiceBuyer) }
              : found,
          ),
          cancellableUntil: refundSummaries.has(found.id)
            ? null
            : cancellableUntilOf(row),
          cancellationPending:
            refundSummaries.get(found.id)?.cancellationPending ?? false,
          cashCollector:
            found.paymentMethod === 'Cash'
              ? (cashCollectors.get(found.seller.id) ?? null)
              : null,
          customerProvidedCup: ownCupOrderIds.has(found.id),
          expectedPoints: expectedPoints.get(found.id) ?? null,
          isSharedCart: !!sharedCartId,
          paymentDeadline: unpaidDeadlineOf(row),
          paymentIntegration: paymentIntegrationOf(found.paymentMethod),
          refundedAmount:
            refundSummaries.get(found.id)?.refundedAmount ?? '0.00',
          returnedPayments: returnedPayments.get(found.id) ?? [],
        };
      }),
      total,
    };
  }

  async getOrder(
    organizationSlug: string,
    orderId: string,
    viewer: OrderViewer | null,
    accessToken: string | null,
  ): Promise<OrderReceiptResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);

    const receipt = await this.findOrderReceipt(
      org.id,
      orderId,
      isValidOrderAccessToken(orderId, accessToken) ? null : viewer?.id,
    );

    const found = await this.findOrderAccess(orderId);
    if (!found || !(await this.canReadOrder(found, viewer, accessToken)))
      throw accessForbiddenError();

    return isOrderCustomer(found, viewer, accessToken)
      ? receipt
      : { ...receipt, cancellableUntil: null };
  }

  private findOrderAccess(orderId: string) {
    return this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      columns: { id: true, sellerId: true, userId: true },
    });
  }

  async canReadOrderById(
    orderId: string,
    viewer: OrderViewer | null,
    accessToken: string | null,
  ): Promise<boolean> {
    const found = await this.findOrderAccess(orderId);

    return !!found && (await this.canReadOrder(found, viewer, accessToken));
  }

  private async canReadOrder(
    {
      id,
      sellerId,
      userId: ownerId,
    }: { id: string; sellerId: string; userId: string | null },
    viewer: OrderViewer | null,
    accessToken: string | null,
  ): Promise<boolean> {
    if (isOrderCustomer({ id, userId: ownerId }, viewer, accessToken))
      return true;
    if (!viewer) return false;
    if (!viewer.hasTwoFactorSession) return false;
    if (viewer.role === 'admin') return true;

    const membership = await this.db.query.member.findFirst({
      where: and(
        eq(member.organizationId, sellerId),
        eq(member.userId, viewer.id),
      ),
      columns: { role: true },
    });

    return !!membership && isAuthorized(membership.role, { order: ['read'] });
  }

  async listAdminBoard(
    organizationSlug: string,
  ): Promise<AdminOrderBoardColumnDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    const now = Date.now();

    return Promise.all(
      ORDER_FLOW_STATUSES.map(async (orderStatus) => ({
        orderStatus,
        orders: (
          await this.db.query.order.findMany({
            where: and(
              eq(order.sellerId, org.id),
              eq(order.orderStatus, orderStatus),
              isNull(order.prepaidPlanId),
              orderStatus === 'OrderPaymentDue'
                ? eq(order.paymentMethod, 'Cash')
                : undefined,
              gte(BOARD_AT, utcTimestampParam(new Date(now - BOARD_WINDOW_MS))),
              or(
                isNull(order.pickupTime),
                lt(order.pickupTime, new Date(now + ADMIN_BOARD_LEAD_MS)),
              ),
            ),
            orderBy:
              orderStatus === 'OrderDelivered'
                ? [desc(order.updatedAt), asc(order.id)]
                : [asc(BOARD_AT), asc(order.createdAt), asc(order.id)],
            limit:
              orderStatus === 'OrderDelivered'
                ? ADMIN_BOARD_DONE_COLUMN_LIMIT
                : ADMIN_BOARD_COLUMN_LIMIT,
            with: ADMIN_ORDER_RELATIONS,
          })
        ).map(toAdminOrderWithInvoice),
      })),
    );
  }

  async listKitchenOrders(
    organizationSlug: string,
    { stationId }: KitchenOrdersQueryDto,
  ): Promise<KitchenOrderResponseDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);

    const [station] = stationId
      ? await this.db
          .select({ id: kitchenStation.id })
          .from(kitchenStation)
          .where(
            and(
              eq(kitchenStation.id, stationId),
              eq(kitchenStation.organizationId, org.id),
            ),
          )
      : [];
    if (stationId && !station) return [];

    const stationIdOf = await this.loadStationIds(org.id);
    const stationItem = station && this.stationItem(stationIdOf, station.id);

    await this.orderFiringService.fireDue(org.id);

    const found = await this.db.query.order.findMany({
      where: and(
        eq(order.sellerId, org.id),
        eq(order.orderStatus, 'OrderProcessing'),
        isNotNull(order.firedAt),
        gte(
          BOARD_AT,
          utcTimestampParam(new Date(Date.now() - BOARD_WINDOW_MS)),
        ),
        stationItem
          ? exists(
              this.db
                .select({ id: orderItem.id })
                .from(orderItem)
                .where(and(eq(orderItem.orderId, order.id), stationItem)),
            )
          : undefined,
      ),
      orderBy: [
        asc(sql`COALESCE(${order.fireAt}, ${order.firedAt})`),
        asc(order.firedAt),
        asc(order.createdAt),
        asc(order.id),
      ],
      limit: ADMIN_BOARD_COLUMN_LIMIT,
      with: ADMIN_ORDER_RELATIONS,
    });

    const refundedQuantities = refundedQuantitiesOf(
      found.length
        ? await this.db
            .select({ items: refund.items })
            .from(refund)
            .where(
              inArray(
                refund.orderId,
                found.map(({ id }) => id),
              ),
            )
        : [],
    );

    const stationItems =
      stationItem && found.length
        ? new Set(
            (
              await this.db
                .select({ id: orderItem.id })
                .from(orderItem)
                .where(
                  and(
                    inArray(
                      orderItem.orderId,
                      found.map(({ id }) => id),
                    ),
                    stationItem,
                  ),
                )
            ).map(({ id }) => id),
          )
        : undefined;

    return found.flatMap((current) => {
      const isPrepared = (item: (typeof current.items)[number], at?: string) =>
        isItemPrepared(item, current.preparedItems, stationIdOf, at);
      // 都做完卻還沒變成可取餐（例如沒做的那份退款了）時照樣列出，才有地方按完成
      const isWaiting = current.items.some(
        (item) =>
          (refundedQuantities.get(item.id) ?? 0) < item.orderQuantity &&
          !isPrepared(item),
      );
      const items = current.items
        .filter((item) => !stationItems || stationItems.has(item.id))
        .map((item) => ({
          ...item,
          isPrepared: isPrepared(item, station?.id),
          refundedQuantity: refundedQuantities.get(item.id) ?? 0,
          otherStationMenuItemIds: [
            item.menuItemId,
            ...(item.addOns ?? []).flatMap(({ comboGroupId, menuItemId }) =>
              comboGroupId ? menuItemId : [],
            ),
          ].filter(
            (id) =>
              station && (stationIdOf.get(id) ?? station.id) !== station.id,
          ),
        }));

      return (stationItems && !items.length) ||
        (isWaiting && items.every(({ isPrepared }) => isPrepared))
        ? []
        : [Object.assign(toAdminOrderWithInvoice(current), { items })];
    });
  }

  async prepareOrder(
    organizationSlug: string,
    orderId: string,
    stationId?: string,
  ): Promise<KitchenPreparationResponseDto> {
    const { isReady, organizationId } = await this.updatePreparedItems(
      organizationSlug,
      orderId,
      stationId,
      markPrepared,
    );

    if (isReady) {
      await this.applyTransitions(
        organizationSlug,
        [orderId],
        'OrderPickupAvailable',
      );

      return { orderStatus: 'OrderPickupAvailable' };
    }

    this.emitPreparationUpdated(organizationId, orderId);

    return { orderStatus: 'OrderProcessing' };
  }

  async undoPreparation(
    organizationSlug: string,
    orderId: string,
    stationId?: string,
  ): Promise<void> {
    const { organizationId } = await this.updatePreparedItems(
      organizationSlug,
      orderId,
      stationId,
      unmarkPrepared,
    );

    this.emitPreparationUpdated(organizationId, orderId);
  }

  private emitPreparationUpdated(
    organizationId: string,
    orderId: string,
  ): void {
    this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
      orderId,
      organizationId,
    } satisfies OrderUpdatedEvent);
  }

  private async updatePreparedItems(
    organizationSlug: string,
    orderId: string,
    stationId: string | undefined,
    update: typeof markPrepared,
  ): Promise<{ isReady: boolean; organizationId: string }> {
    const org = await this.getOrgBySlug(organizationSlug);
    const stationIdOf = await this.loadStationIds(org.id);

    const isReady = await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({
          orderStatus: order.orderStatus,
          preparedItems: order.preparedItems,
        })
        .from(order)
        .where(and(eq(order.id, orderId), eq(order.sellerId, org.id)))
        .for('update');
      if (!found) throw notFoundError('orderNotFound');
      if (found.orderStatus !== 'OrderProcessing')
        throw badRequestError('statusChanged');

      const [items, refunds] = await Promise.all([
        tx.select().from(orderItem).where(eq(orderItem.orderId, orderId)),
        tx
          .select({ items: refund.items })
          .from(refund)
          .where(eq(refund.orderId, orderId)),
      ]);
      const refundedQuantities = refundedQuantitiesOf(refunds);
      const preparedItems = update(
        items,
        found.preparedItems,
        stationIdOf,
        stationId,
      );
      await tx
        .update(order)
        .set({ preparedItems })
        .where(eq(order.id, orderId));

      return items.every(
        (item) =>
          (refundedQuantities.get(item.id) ?? 0) >= item.orderQuantity ||
          isItemPrepared(item, preparedItems, stationIdOf),
      );
    });

    return { isReady, organizationId: org.id };
  }

  private async loadStationIds(
    organizationId: string,
  ): Promise<Map<string, string>> {
    const [items, sectionSettings, parentSectionIdOf] = await Promise.all([
      this.db
        .select({
          catalogSectionId: catalogItem.catalogSectionId,
          id: menuItem.id,
          kitchenStationId: menuItem.kitchenStationId,
        })
        .from(menuItem)
        .innerJoin(menu, eq(menu.id, menuItem.menuId))
        .leftJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
        .where(eq(menu.organizationId, organizationId)),
      loadSectionSettings(this.db, organizationId),
      loadSectionParents(this.db, organizationId),
    ]);

    // 上架列自己的設定 → 目錄分類鏈上最近一層本店有設定的分類
    const stationOf = (item: (typeof items)[number]) =>
      item.kitchenStationId ??
      sectionSetting(
        parentSectionIdOf,
        (sectionId) => sectionSettings.get(sectionId)?.kitchenStationId,
        item.catalogSectionId,
      );

    return new Map(
      items.flatMap((item) => {
        const station = stationOf(item);
        return station ? [[item.id, station] as const] : [];
      }),
    );
  }

  private stationItem(
    stationIdOf: ReadonlyMap<string, string>,
    stationId: string,
  ): SQL {
    // 對不到工作站（或品項已刪除）的品項每個工作站都列，否則會從分站畫面消失
    const routedIds = [...stationIdOf.keys()];
    const stationItemIds = routedIds.filter(
      (id) => stationIdOf.get(id) === stationId,
    );
    const comboOptions = sql`jsonb_path_query(coalesce(${orderItem.addOns}, '[]'), '$[*] ? (exists(@.comboGroupId))') as option`;
    const optionId = sql<string>`option ->> 'menuItemId'`;

    // 套餐本身沒設工作站時只看選到的品項，否則每份套餐都會出現在每個工作站
    return or(
      inArray(orderItem.menuItemId, stationItemIds),
      and(
        notInArray(orderItem.menuItemId, routedIds),
        sql`not exists (select 1 from ${comboOptions})`,
      ),
      sql`exists (select 1 from ${comboOptions} where ${or(
        inArray(optionId, stationItemIds),
        notInArray(optionId, routedIds),
      )})`,
    )!;
  }

  async listPublicBoard(
    organizationSlug: string,
  ): Promise<OrderBoardItemDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);

    return this.listPublicBoardByOrganizationId(org.id);
  }

  async listPublicBoardByOrganizationId(
    organizationId: string,
  ): Promise<OrderBoardItemDto[]> {
    // 取餐號每天從 1 重編，跨日的舊單會和今天的同號
    const since = new Date(
      Math.min(startOfDay().getTime(), Date.now() - PUBLIC_BOARD_MIN_WINDOW_MS),
    );

    const found = await this.db
      .select({
        orderId: order.id,
        orderNumber: order.orderNumber,
        orderStatus: sql<OrderBoardStatus>`${order.orderStatus}`,
        mode: order.mode,
        pickupTime: order.pickupTime,
        tableNumber: order.tableNumber,
      })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          gte(BOARD_AT, utcTimestampParam(since)),
          inArray(order.orderStatus, [...ORDER_BOARD_STATUSES]),
          or(
            ne(order.orderStatus, 'OrderProcessing'),
            isNotNull(order.firedAt),
          ),
          or(
            ne(order.orderStatus, 'OrderPaymentDue'),
            eq(order.paymentMethod, 'Cash'),
          ),
        ),
      )
      .orderBy(asc(BOARD_AT), asc(order.createdAt), asc(order.id));

    const ownCupOrderIds = await this.ownCupOrderIdsOf(
      found.map(({ orderId }) => orderId),
    );

    return found.map((item) => ({
      ...item,
      customerProvidedCup: ownCupOrderIds.has(item.orderId),
    }));
  }

  private async ownCupOrderIdsOf(orderIds: string[]): Promise<Set<string>> {
    if (!orderIds.length) return new Set();

    const items = await this.db
      .select({
        id: orderItem.id,
        orderId: orderItem.orderId,
        orderQuantity: orderItem.orderQuantity,
      })
      .from(orderItem)
      .where(and(inArray(orderItem.orderId, orderIds), ownCupItemSql));
    if (!items.length) return new Set();

    const refundedQuantities = refundedQuantitiesOf(
      await this.db
        .select({ items: refund.items })
        .from(refund)
        .where(
          inArray(
            refund.orderId,
            items.map(({ orderId }) => orderId),
          ),
        ),
    );

    return new Set(
      items
        .filter(
          ({ id, orderQuantity }) =>
            (refundedQuantities.get(id) ?? 0) < orderQuantity,
        )
        .map(({ orderId }) => orderId),
    );
  }

  async applyTransitions(
    organizationSlug: string,
    orderIds: string[],
    toStatus: OrderStatus,
    cancelReason?: CancelReason,
  ): Promise<AdminOrderResponseDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);

    const found = await this.db.query.order.findMany({
      where: and(inArray(order.id, orderIds), eq(order.sellerId, org.id)),
      orderBy: asc(order.id),
      with: { items: true },
    });
    if (found.length !== orderIds.length) throw notFoundError('orderNotFound');

    const planned = found.map((current) => {
      const rule = getAvailableTransitions(current).find(
        (available) => available.toStatus === toStatus,
      );
      if (!rule) throw badRequestError('statusChanged');

      return { current, rule };
    });

    const changedOfferStock = new Set<string>();
    const firedOrders = new Set<string>();
    const { notices, referralRewardsChanged, updated } =
      await this.db.transaction(async (tx) => {
        const results: AdminOrderResponseDto[] = [];
        const visits: {
          id: string;
          sellerId: string;
          userId: string | null;
        }[] = [];

        for (const { current, rule } of planned) {
          const {
            fired,
            offerStockChanged,
            updated: [updated],
          } = await this.runTransition(tx, rule, [current.id]);
          if (!updated)
            throw badRequestError(
              toStatus === 'OrderPaymentDue' &&
                (await tx.$count(refund, eq(refund.orderId, current.id)))
                ? 'orderRefunded'
                : 'statusChanged',
            );

          if (offerStockChanged.size) changedOfferStock.add(current.id);
          for (const id of fired) firedOrders.add(id);
          if (rule.changesCustomerSerial) visits.push(updated);
          results.push(
            toAdminOrder({
              ...current,
              ...updated,
            }),
          );
        }
        const notices = await syncCustomerSerials(tx, visits);
        const referralRewardsChanged = await syncReferralRewards(tx, visits);

        return {
          notices,
          referralRewardsChanged,
          updated: results.map((result) => ({
            ...result,
            customerMilestones: notices
              .filter(
                (notice) =>
                  notice.kind === 'reached' && notice.orderId === result.id,
              )
              .map(toCustomerMilestone),
          })),
        };
      });
    if (notices.length)
      this.eventEmitter.emit(CUSTOMER_MILESTONE_EVENT, {
        notices,
      } satisfies CustomerMilestoneEvent);
    if (referralRewardsChanged) this.eventEmitter.emit(REFERRAL_REWARD_EVENT);

    for (const { current, rule } of planned)
      this.emitTransitioned(
        rule,
        [{ id: current.id, sellerId: org.id }],
        [],
        changedOfferStock.has(current.id) ? new Set([org.id]) : undefined,
        firedOrders,
        cancelReason,
      );

    return updated;
  }

  private async sellerCurrency(
    tx: Pick<DrizzleDB, 'select'>,
    orderIds: string[],
  ): Promise<string> {
    const [{ currency }] = await tx
      .select({ currency: organization.currency })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(inArray(order.id, orderIds));

    return currency;
  }

  private async runTransition(
    tx: Pick<
      DrizzleDB,
      'delete' | 'execute' | 'insert' | 'query' | 'select' | 'update'
    >,
    rule: OrderTransitionRule,
    orderIds: string[],
    extra: { set?: PgUpdateSetSource<typeof order>; where?: SQL } = {},
  ) {
    const firedBeforeTransition = new Set(
      rule.firesOrder
        ? (
            await tx
              .update(order)
              .set({ firedAt: new Date() })
              .where(
                and(
                  inArray(order.id, orderIds),
                  eq(order.orderStatus, rule.fromStatus),
                  isNull(order.firedAt),
                  rule.where?.(),
                  extra.where,
                ),
              )
              .returning({ id: order.id })
          ).map(({ id }) => id)
        : [],
    );
    const pointsSnapshot =
      rule.recordsPayment &&
      pointsSnapshotOf(await this.sellerCurrency(tx, orderIds));
    const transitioned = await tx
      .update(order)
      .set({
        orderStatus: rule.toStatus,
        ...rule.extraSet?.(),
        ...pointsSnapshot,
        ...extra.set,
      })
      .where(
        and(
          inArray(order.id, orderIds),
          eq(order.orderStatus, rule.fromStatus),
          rule.where?.(),
          extra.where,
        ),
      )
      .returning();
    const updated =
      rule.recordsPayment && rule.toStatus === 'OrderProcessing'
        ? await this.orderFiringService.schedule(tx, transitioned)
        : transitioned;

    const lowStock: LowStockReachedEvent[] = [];
    const offerStockChanged = new Set<string>();
    if (rule.restoresInventory && updated.length > 1)
      await this.inventoryTransactionsService.lockHeldStock(
        updated.map(({ id }) => id),
        tx,
      );

    for (const { discountCode, id, sellerId } of updated) {
      if (rule.recordsPayment) await this.pointsService.earnForOrder(tx, id);

      if (rule.withdrawsPoints)
        await this.pointsService.withdrawUnusedEarn(tx, id);

      if (rule.revokesSpendCoupons)
        await this.couponsService.revokeUnearnedSpendCoupons(tx, id);

      if (rule.revokesPoints)
        await this.pointsService.revokeForCancelledOrder(tx, id);

      if (rule.restoresCoupon && discountCode)
        await this.couponsService.restore(tx, {
          code: discountCode,
          orderId: id,
        });

      if (rule.releasesPrepaidTickets) await releasePrepaidTickets(tx, id);

      if (
        rule.restoresInventory &&
        (await this.inventoryTransactionsService.restoreAll(id, tx))
      )
        offerStockChanged.add(sellerId);

      if (rule.consumesInventory) {
        // 客人已付款，庫存不足也不能退回訂單，只能超賣並提醒店員；
        // 例外是取消後才付款，限量不夠就改退款，不超賣
        const consumed = await this.inventoryTransactionsService.consume(
          id,
          tx,
          { enforceStock: rule.enforcesStock === true },
        );
        if (consumed.offerStockChanged) offerStockChanged.add(sellerId);
        if (consumed.lowStock.length)
          lowStock.push({
            organizationId: sellerId,
            ingredients: consumed.lowStock,
          });
      }
    }

    const fired = new Set(
      updated
        .filter(
          ({ firedAt, id }) =>
            firedBeforeTransition.has(id) || (rule.recordsPayment && firedAt),
        )
        .map(({ id }) => id),
    );

    return { fired, lowStock, offerStockChanged, updated };
  }

  private emitTransitioned(
    rule: OrderTransitionRule,
    orders: { id: string; sellerId: string; sharedCartId?: string | null }[],
    lowStock: LowStockReachedEvent[] = [],
    offerStockChanged = new Set<string>(),
    fired = new Set<string>(),
    cancelReason?: OrderCancelReason,
  ): void {
    for (const { id, sellerId, sharedCartId } of orders) {
      if (sharedCartId)
        this.eventEmitter.emit(SHARED_CART_UPDATED_EVENT, {
          sharedCartId,
        } satisfies SharedCartUpdatedEvent);

      this.eventEmitter.emit(ORDER_STATUS_UPDATED_EVENT, {
        orderId: id,
        orderStatus: rule.toStatus,
        organizationId: sellerId,
        direction: rule.direction,
        ...(cancelReason && { cancelReason }),
      } satisfies OrderStatusUpdatedEvent);

      if (rule.recordsPayment)
        this.eventEmitter.emit(ORDER_PAID_EVENT, { orderId: id });

      if (fired.has(id))
        this.eventEmitter.emit(ORDER_FIRED_EVENT, {
          orderId: id,
          organizationId: sellerId,
        } satisfies OrderFiredEvent);
    }

    for (const event of lowStock)
      this.eventEmitter.emit(LOW_STOCK_REACHED_EVENT, event);

    if (rule.consumesInventory || rule.restoresInventory)
      for (const sellerId of new Set(orders.map(({ sellerId }) => sellerId)))
        void this.menuStockService.refresh(
          sellerId,
          offerStockChanged.has(sellerId),
        );
  }

  async updateOrderCustomer(
    organizationSlug: string,
    orderId: string,
    customer: CreateOrderCustomerDto,
  ): Promise<OrderResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, org.id)),
      with: { items: true },
    });
    if (!found) throw notFoundError('orderNotFound');

    const [updated] = await this.db
      .update(order)
      .set({ customer })
      .where(eq(order.id, orderId))
      .returning();

    this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
      orderId,
      organizationId: org.id,
    } satisfies OrderUpdatedEvent);

    return { ...found, ...updated };
  }

  async createPaymentAttempt(
    orderId: string,
    integration: EcpayIntegration,
    returnUrl: string | null,
    merchantId: string | null,
  ): Promise<
    OrderResponseDto & { confirmationNumber: string; merchantTradeNo: string }
  > {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, orderId),
      with: { items: true },
    });
    if (!found) throw notFoundError('orderNotFound');

    const { confirmationNumber } = found;
    if (found.paymentMethod === 'Cash' || !confirmationNumber)
      throw badRequestError('onlinePaymentNotRequired');

    if (paymentIntegrationOf(found.paymentMethod) !== integration)
      throw badRequestError(
        integration === 'embedded'
          ? 'embeddedPaymentUnavailable'
          : 'paymentPageOutdated',
      );
    if (integration === 'embedded' && !hasConsumerContact(found.customer))
      throw badRequestError('paymentContactRequired');

    const deadline = paymentDeadlineOf(found);

    const merchantTradeNo = generateMerchantTradeNo();

    await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ orderStatus: order.orderStatus })
        .from(order)
        .where(eq(order.id, orderId))
        .for('update');
      if (
        locked?.orderStatus !== 'OrderPaymentDue' ||
        Date.now() > deadline.getTime()
      )
        throw badRequestError('notAwaitingPayment');

      const [{ attempts }] = await tx
        .select({ attempts: count() })
        .from(ecpayPaymentAttempt)
        .where(eq(ecpayPaymentAttempt.orderId, orderId));
      if (attempts >= MAX_PAYMENT_ATTEMPTS_PER_ORDER)
        throw conflictError('paymentAttemptsExhausted');

      await tx.insert(ecpayPaymentAttempt).values({
        merchantTradeNo,
        orderId,
        integration,
        merchantId,
        // SDK 直接扣款的付款方式不會再打建立交易，取得 Token 起就可能扣款
        paymentRequestedAt:
          integration === 'embedded' && isChargedInSdk(found.paymentMethod)
            ? new Date()
            : null,
        returnUrl,
      });
    });

    return { ...found, confirmationNumber, merchantTradeNo };
  }

  async startEmbeddedPayment(
    merchantTradeNo: string,
    viewer: OrderViewer | null,
    accessToken: string | null,
  ): Promise<Date> {
    const [found] = await this.db
      .select({
        createdAt: order.createdAt,
        heldModifierStock: order.heldModifierStock,
        heldOfferStock: order.heldOfferStock,
        orderId: order.id,
        orderStatus: order.orderStatus,
        paymentMethod: order.paymentMethod,
        pickupTime: order.pickupTime,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          eq(ecpayPaymentAttempt.integration, 'embedded'),
        ),
      );
    if (
      !found ||
      !(await this.canReadOrderById(found.orderId, viewer, accessToken))
    )
      throw notFoundError('orderNotFound');

    if (
      found.orderStatus !== 'OrderPaymentDue' ||
      Date.now() > paymentDeadlineOf(found).getTime()
    )
      throw badRequestError('notAwaitingPayment');

    const stamped = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ orderStatus: order.orderStatus })
        .from(order)
        .where(eq(order.id, found.orderId))
        .for('update');
      if (locked?.orderStatus !== 'OrderPaymentDue')
        throw badRequestError('notAwaitingPayment');

      const [updated] = await tx
        .update(ecpayPaymentAttempt)
        .set({ paymentRequestedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
            isNull(ecpayPaymentAttempt.paymentRequestedAt),
          ),
        )
        .returning({
          paymentRequestedAt: ecpayPaymentAttempt.paymentRequestedAt,
        });

      return updated;
    });

    if (!stamped?.paymentRequestedAt)
      throw conflictError('embeddedPaymentAlreadyRequested');

    return stamped.paymentRequestedAt;
  }

  async releaseEmbeddedPaymentRequest(
    merchantTradeNo: string,
    requestedAt: Date,
  ): Promise<void> {
    await this.db
      .update(ecpayPaymentAttempt)
      .set({ paymentRequestedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          eq(ecpayPaymentAttempt.paymentRequestedAt, requestedAt),
        ),
      );
  }

  async isEmbeddedPaymentAttempt(merchantTradeNo: string): Promise<boolean> {
    const [found] = await this.db
      .select({ integration: ecpayPaymentAttempt.integration })
      .from(ecpayPaymentAttempt)
      .where(eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo));

    return found?.integration === 'embedded';
  }

  async findPaymentReturnUrl(merchantTradeNo: string): Promise<string | null> {
    const [found] = await this.db
      .select({ returnUrl: ecpayPaymentAttempt.returnUrl })
      .from(ecpayPaymentAttempt)
      .where(eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo));

    return found?.returnUrl ?? null;
  }

  async recordPaymentResult(
    body: Record<string, string>,
  ): Promise<PaymentResultOutcome> {
    if (body.SimulatePaid === '1') return 'ignored';

    const succeeded = body.RtnCode === '1';

    if (!succeeded && ECPAY_PENDING_RTN_CODES.has(body.RtnCode)) {
      this.logger.warn(
        `綠界回報付款結果待確認：${body.MerchantTradeNo}（${body.RtnCode} ${body.RtnMsg}），維持待付款交給對帳`,
      );

      return 'ignored';
    }

    if (succeeded) {
      const [paid] = await this.db
        .select({ sellerId: order.sellerId })
        .from(order)
        .where(
          eq(order.id, this.attemptOrderId(this.db, body.MerchantTradeNo)),
        );
      if (paid?.sellerId)
        await this.menuStockService
          .resetDailyLimits(paid.sellerId)
          .catch((error: unknown) =>
            this.logger.error(
              `Failed to reset daily limits of organization ${paid.sellerId}`,
              error,
            ),
          );
    }

    const transitioned = await this.db.transaction(async (tx) => {
      if (succeeded)
        await tx
          .update(ecpayPaymentAttempt)
          .set({
            authorizationNo: body.gwsr || undefined,
            chargeFee: toAmount(body.PaymentTypeChargeFee),
            paidAmount: toAmount(body.TradeAmt),
            paidAt: toPaymentDate(body.PaymentDate),
            tradeNo: body.TradeNo || undefined,
            updatedAt: new Date(),
          })
          .where(eq(ecpayPaymentAttempt.merchantTradeNo, body.MerchantTradeNo));

      const [current] = await tx
        .select({
          id: order.id,
          merchantTradeNo: order.merchantTradeNo,
          orderStatus: order.orderStatus,
          paymentDate: order.paymentDate,
          paymentExpiredAt: order.paymentExpiredAt,
          prepaidPlanId: order.prepaidPlanId,
          sharedCartId: order.sharedCartId,
          total: order.total,
          tradeNo: order.tradeNo,
          userId: order.userId,
        })
        .from(order)
        .where(eq(order.id, this.attemptOrderId(tx, body.MerchantTradeNo)))
        .for('update');

      if (!succeeded) {
        await tx
          .update(ecpayPaymentAttempt)
          .set({ failedAt: new Date(), updatedAt: new Date() })
          .where(eq(ecpayPaymentAttempt.merchantTradeNo, body.MerchantTradeNo));

        if (
          current?.sharedCartId &&
          current.orderStatus === 'OrderPaymentDue' &&
          (await this.hasOtherOpenPayment(tx, current.id, body.MerchantTradeNo))
        )
          return { held: true };
      }

      const paidStatus = current?.prepaidPlanId
        ? 'OrderDelivered'
        : 'OrderProcessing';
      const rule =
        current &&
        !(succeeded && isBuyerDeleted(current)) &&
        findTransition(
          'payment',
          current.orderStatus,
          succeeded ? paidStatus : 'OrderProblem',
        );
      const isReordered =
        succeeded &&
        !!current &&
        (current.orderStatus === 'OrderProblem' ||
          (current.orderStatus === 'OrderCancelled' &&
            !!current.paymentExpiredAt)) &&
        (await isReorderedFromSharedCart(tx, current));
      if (
        rule &&
        !isReordered &&
        (!rule.enforcesStock ||
          (await this.isRevivable(
            tx,
            current.id,
            toPaymentDate(body.PaymentDate),
          )))
      ) {
        const transition = (db: typeof tx) =>
          this.runTransition(db, rule, [current.id], {
            set: {
              merchantTradeNo: body.MerchantTradeNo,
              tradeNo: body.TradeNo,
              ...(succeeded && {
                authorizationNo: body.gwsr || undefined,
                paymentDate: toPaymentDate(body.PaymentDate) ?? new Date(),
                paymentMethodId: body.card4no || undefined,
              }),
            },
            where: succeeded
              ? sql`${order.total} = ${Number(body.TradeAmt)}`
              : undefined,
          });
        const result = rule.enforcesStock
          ? await tx.transaction(transition).catch((error: unknown) => {
              if (error instanceof InsufficientStockError) return undefined;
              throw error;
            })
          : await transition(tx);
        const updated = result?.updated[0];
        if (result && updated)
          return {
            fired: result.fired,
            lowStock: result.lowStock,
            offerStockChanged: result.offerStockChanged,
            rule,
            updated,
          };
      }

      const refundReason = isReordered
        ? 'duplicate'
        : succeeded
          ? unrecognizedPaymentReason(current, body)
          : undefined;
      if (!refundReason) return undefined;

      await tx
        .update(ecpayPaymentAttempt)
        .set({ refundReason, refundStatus: 'pending', updatedAt: new Date() })
        .where(
          and(
            eq(ecpayPaymentAttempt.merchantTradeNo, body.MerchantTradeNo),
            isNull(ecpayPaymentAttempt.refundStatus),
          ),
        );

      return { refundReason };
    });

    if (transitioned && 'held' in transitioned) {
      this.logger.warn(
        `共享點餐的付款失敗，但同一張訂單還有其他付款沒有結果，先不放回餐點：${body.MerchantTradeNo}`,
      );

      return 'held';
    }

    if (transitioned && 'refundReason' in transitioned) {
      this.logger.warn(
        `綠界付款無法認列進訂單，待退回：${body.MerchantTradeNo}（綠界交易 ${body.TradeNo}，金額 ${body.TradeAmt}，原因 ${transitioned.refundReason}）`,
      );

      return 'refundPending';
    }

    if (!transitioned) return this.classifyUnmatchedPayment(body, succeeded);

    this.emitTransitioned(
      transitioned.rule,
      [transitioned.updated],
      transitioned.lowStock,
      transitioned.offerStockChanged,
      transitioned.fired,
    );

    return 'handled';
  }

  private async hasOtherOpenPayment(
    tx: Pick<DrizzleDB, 'select'>,
    orderId: string,
    failedTradeNo: string,
  ): Promise<boolean> {
    const attempts = await tx
      .select({
        createdAt: ecpayPaymentAttempt.createdAt,
        failedAt: ecpayPaymentAttempt.failedAt,
        integration: ecpayPaymentAttempt.integration,
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        paymentRequestedAt: ecpayPaymentAttempt.paymentRequestedAt,
        refundStatus: ecpayPaymentAttempt.refundStatus,
      })
      .from(ecpayPaymentAttempt)
      .where(eq(ecpayPaymentAttempt.orderId, orderId));
    const failed = attempts.find(
      ({ merchantTradeNo }) => merchantTradeNo === failedTradeNo,
    );
    const now = Date.now();

    return attempts.some(
      ({
        createdAt,
        failedAt,
        integration,
        paymentRequestedAt,
        refundStatus,
      }) => {
        if (failedAt || refundStatus) return false;

        const sentAt = integration === 'aio' ? createdAt : paymentRequestedAt;
        if (sentAt) return sentAt.getTime() > now - BANK_PENDING_MS;

        return (
          !!failed &&
          createdAt > failed.createdAt &&
          createdAt.getTime() > now - UNSENT_PAYMENT_MS
        );
      },
    );
  }

  // 取消後才付款：比照下單時的檢查，確定現在還能照原單製作才補回
  private async isRevivable(
    tx: Pick<DrizzleDB, 'query' | 'select'>,
    orderId: string,
    paidAt: Date | undefined,
  ): Promise<boolean> {
    const [found] = await tx
      .select({
        closedAt: organization.closedAt,
        comingSoon: organization.comingSoon,
        driveThruEnabled: organization.driveThruEnabled,
        isTrial: order.isTrial,
        mode: order.mode,
        openingDate: organization.openingDate,
        openingHours: organization.openingHours,
        pickupTime: order.pickupTime,
        prepaidPlanId: order.prepaidPlanId,
        sellerId: order.sellerId,
      })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(eq(order.id, orderId));
    if (!found || found.closedAt) return false;

    if (found.prepaidPlanId) return true;

    const now = new Date();
    if (isComingSoon(found, now) && !found.isTrial) return false;
    if (isDriveThruUnavailable(found, found.mode)) return false;

    if (found.mode === 'pickup') {
      if (!found.pickupTime || found.pickupTime <= now) return false;
    } else {
      // 沒有取餐時間的訂單要當場做，付款太久才得知時顧客已經離開
      if (paidAt && paidAt.getTime() < now.getTime() - PAYMENT_WINDOW_MS)
        return false;

      const specialHours = await findSpecialHours(
        tx,
        found.sellerId,
        new Date(now.getTime() - DAY_MS),
        new Date(now.getTime() + DAY_MS),
      );
      if (!openingCalendar(found.openingHours, specialHours).isOpenAt(now))
        return false;
    }

    const items = await tx
      .select({
        addOns: orderItem.addOns,
        menuItemId: orderItem.menuItemId,
        modifiers: orderItem.modifiers,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, orderId));
    const menuItemIds = items.flatMap(({ addOns, menuItemId }) => [
      menuItemId,
      ...(addOns ?? []).map((addOn) => addOn.menuItemId),
    ]);
    const modifierIds = items.flatMap(({ addOns, modifiers }) =>
      [modifiers ?? [], ...(addOns ?? []).map((addOn) => addOn.modifiers)]
        .flat()
        .map(({ modifierId }) => modifierId),
    );

    const unavailable = ['SoldOut', 'Discontinued'] as const;
    const [unavailableOffer] = await tx
      .select({ id: offer.id })
      .from(offer)
      .where(
        and(
          inArray(offer.menuItemId, menuItemIds),
          inArray(offer.availability, [...unavailable]),
        ),
      )
      .limit(1);
    if (unavailableOffer) return false;

    if (!modifierIds.length) return true;

    // 快照的選項 id 是目錄 id，供應狀態在本店覆寫列上；沒有覆寫列的目錄選項沒有供應狀態可查
    const storeModifierIds = [
      ...(await loadStoreModifierIds(tx, found.sellerId, modifierIds)).values(),
    ];
    if (!storeModifierIds.length) return true;

    const [unavailableModifier] = await tx
      .select({ id: modifier.id })
      .from(modifier)
      .where(
        and(
          inArray(modifier.id, storeModifierIds),
          inArray(modifier.availability, [...unavailable]),
        ),
      )
      .limit(1);

    return !unavailableModifier;
  }

  async findAttemptOrderId(merchantTradeNo: string): Promise<string | null> {
    const [found] = await this.attemptOrderId(this.db, merchantTradeNo);

    return found?.orderId ?? null;
  }

  private attemptOrderId(
    db: Pick<DrizzleDB, 'select'>,
    merchantTradeNo: string,
  ) {
    return db
      .select({ orderId: ecpayPaymentAttempt.orderId })
      .from(ecpayPaymentAttempt)
      .where(eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo));
  }

  private async classifyUnmatchedPayment(
    body: Record<string, string>,
    succeeded: boolean,
  ): Promise<PaymentResultOutcome> {
    const found = await this.db.query.order.findFirst({
      where: eq(order.id, this.attemptOrderId(this.db, body.MerchantTradeNo)),
      columns: {
        discountCode: true,
        orderStatus: true,
        paymentDate: true,
        total: true,
      },
    });

    if (!found) {
      this.logger.error(
        `綠界付款通知找不到對應訂單：${body.MerchantTradeNo}（通知金額 ${body.TradeAmt}）`,
      );

      return 'unmatched';
    }

    if (found.paymentDate) {
      this.logger.log(
        `綠界付款通知重複送達，訂單已認列：${body.MerchantTradeNo}`,
      );

      return 'handled';
    }

    if (!succeeded && found.orderStatus === 'OrderProblem') {
      this.logger.log(
        `綠界付款失敗通知重複送達，訂單已標記異常：${body.MerchantTradeNo}`,
      );

      return 'handled';
    }

    if (Number(found.total) !== Number(body.TradeAmt))
      this.logger.error(
        `綠界付款通知金額與訂單不符：${body.MerchantTradeNo}（訂單 ${found.total}，通知 ${body.TradeAmt}）`,
      );
    else if (succeeded && found.orderStatus === 'OrderProblem')
      this.logger.error(
        `綠界回報已付款但訂單為異常，用了優惠券（${found.discountCode ?? '無'}）、預購券或員工免費額度所以不自動補正，需人工確認使用狀態：${body.MerchantTradeNo}`,
      );
    else
      this.logger.error(
        `綠界付款通知對應的訂單不在待付款狀態：${body.MerchantTradeNo}（目前 ${found.orderStatus}，通知金額 ${body.TradeAmt}）`,
      );

    return 'unmatched';
  }

  async findOrdersToReconcile(limit: number): Promise<
    {
      attempts: ReconcilableAttempt[];
      confirmationNumber: string | null;
      id: string;
      isHeld: boolean;
      orderStatus: OrderStatus;
      paymentDeadline: Date;
      paymentMethod: PaymentMethod;
    }[]
  > {
    const now = Date.now();
    const attemptsOf = (where: SQL | undefined) =>
      this.db
        .select({ one: sql`1` })
        .from(ecpayPaymentAttempt)
        .where(and(eq(ecpayPaymentAttempt.orderId, order.id), where));
    const isHeld = and(
      eq(order.orderStatus, 'OrderPaymentDue'),
      isNotNull(order.sharedCartId),
      exists(attemptsOf(isNotNull(ecpayPaymentAttempt.failedAt))),
      notExists(
        attemptsOf(
          and(
            eq(ecpayPaymentAttempt.integration, 'embedded'),
            isNull(ecpayPaymentAttempt.paymentRequestedAt),
            gt(
              ecpayPaymentAttempt.createdAt,
              new Date(now - UNSENT_PAYMENT_MS),
            ),
          ),
        ),
      ),
    );
    const columns = {
      confirmationNumber: order.confirmationNumber,
      id: order.id,
      isHeld: sql<boolean>`${isHeld}`,
      orderStatus: order.orderStatus,
      paymentDeadline: RECONCILE_DEADLINE,
      paymentMethod: order.paymentMethod,
    };

    const open = await this.db
      .select(columns)
      .from(order)
      .where(
        or(
          and(
            eq(order.orderStatus, 'OrderPaymentDue'),
            lt(RECONCILE_DEADLINE, utcTimestampParam(new Date(now))),
          ),
          isHeld,
          isProblemAwaitingRecheck(now),
        ),
      )
      .orderBy(asc(order.createdAt))
      .limit(limit);

    const lastAttemptAt = sql`max(${ecpayPaymentAttempt.createdAt})`;
    const cancelled =
      open.length < limit
        ? await this.db
            .select(columns)
            .from(order)
            .where(
              and(
                eq(order.orderStatus, 'OrderCancelled'),
                isNull(order.paymentDate),
                isNull(order.reconciledAt),
                inArray(
                  order.id,
                  this.db
                    .select({ orderId: ecpayPaymentAttempt.orderId })
                    .from(ecpayPaymentAttempt)
                    .where(
                      and(
                        isNull(ecpayPaymentAttempt.refundStatus),
                        gte(
                          ecpayPaymentAttempt.createdAt,
                          new Date(now - CANCELLED_RECHECK_WINDOW_MS),
                        ),
                      ),
                    )
                    .groupBy(ecpayPaymentAttempt.orderId)
                    .having(
                      lt(
                        lastAttemptAt,
                        utcTimestampParam(
                          new Date(now - CANCELLED_RECHECK_DELAY_MS),
                        ),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(asc(order.createdAt))
            .limit(limit - open.length)
        : [];
    const candidates = [...open, ...cancelled];

    const attempts = candidates.length
      ? await this.db
          .select({
            createdAt: ecpayPaymentAttempt.createdAt,
            failedAt: ecpayPaymentAttempt.failedAt,
            integration: ecpayPaymentAttempt.integration,
            merchantId: ecpayPaymentAttempt.merchantId,
            merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
            orderId: ecpayPaymentAttempt.orderId,
            paymentRequestedAt: ecpayPaymentAttempt.paymentRequestedAt,
          })
          .from(ecpayPaymentAttempt)
          .where(
            and(
              inArray(
                ecpayPaymentAttempt.orderId,
                candidates.map(({ id }) => id),
              ),
              // 已標記待退回的付款不會認列進這張訂單，不再拿來查證
              isNull(ecpayPaymentAttempt.refundStatus),
            ),
          )
          .orderBy(desc(ecpayPaymentAttempt.createdAt))
      : [];

    return candidates.map((candidate) => ({
      ...candidate,
      attempts: attempts
        .filter(({ orderId }) => orderId === candidate.id)
        .map(
          ({
            createdAt,
            failedAt,
            integration,
            merchantId,
            merchantTradeNo,
            paymentRequestedAt,
          }) => ({
            createdAt,
            failedAt,
            integration,
            merchantId,
            merchantTradeNo,
            paymentRequestedAt,
          }),
        ),
    }));
  }

  async findPaymentAttemptsToRecheck(
    orderId: string,
  ): Promise<ReconcilableAttempt[]> {
    return this.db
      .select({
        createdAt: ecpayPaymentAttempt.createdAt,
        failedAt: ecpayPaymentAttempt.failedAt,
        integration: ecpayPaymentAttempt.integration,
        merchantId: ecpayPaymentAttempt.merchantId,
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        paymentRequestedAt: ecpayPaymentAttempt.paymentRequestedAt,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .where(
        and(
          eq(ecpayPaymentAttempt.orderId, orderId),
          eq(order.orderStatus, 'OrderPaymentDue'),
          isNull(ecpayPaymentAttempt.refundStatus),
          or(
            eq(ecpayPaymentAttempt.integration, 'aio'),
            isNotNull(ecpayPaymentAttempt.paymentRequestedAt),
          ),
        ),
      )
      .orderBy(desc(ecpayPaymentAttempt.createdAt));
  }

  async markReconciled(orderIds: string[]): Promise<void> {
    if (!orderIds.length) return;

    await this.db.transaction(async (tx) => {
      await this.lockOrders(tx, orderIds);

      await tx
        .update(order)
        .set({ reconciledAt: new Date() })
        .where(inArray(order.id, orderIds));
    });
  }

  // 多筆訂單一律依 id 順序上鎖，和移除出單機鎖訂單的順序一致，否則兩邊各握一部分會死結
  private async lockOrders(tx: Pick<DrizzleDB, 'select'>, orderIds: string[]) {
    await tx
      .select({ id: order.id })
      .from(order)
      .where(inArray(order.id, orderIds))
      .orderBy(asc(order.id))
      .for('update');
  }

  async cancelOrders(orderIds: string[]): Promise<void> {
    if (!orderIds.length) return;

    const { offerStockChanged, updated: cancelled } = await this.db.transaction(
      async (tx) => {
        await this.lockOrders(tx, orderIds);

        return this.runTransition(tx, CANCEL_UNPAID_ORDER, orderIds, {
          set: { paymentExpiredAt: new Date() },
        });
      },
    );

    this.emitTransitioned(
      CANCEL_UNPAID_ORDER,
      cancelled,
      [],
      offerStockChanged,
    );

    if (cancelled.length)
      this.logger.log(`自動取消 ${cancelled.length} 筆逾時未付款訂單`);
  }

  // 不寫 paymentExpiredAt：之後才到帳的付款要退回，不能讓訂單復活
  async cancelUnpaidOrder(orderId: string): Promise<boolean> {
    const { offerStockChanged, updated } = await this.db.transaction(
      async (tx) => {
        const result = await this.runTransition(
          tx,
          CANCEL_UNPAID_ORDER,
          [orderId],
          { where: ne(order.paymentMethod, 'Cash') },
        );
        if (result.updated.length) await releaseSharedCartItems(tx, orderId);

        return result;
      },
    );

    this.emitTransitioned(
      CANCEL_UNPAID_ORDER,
      updated,
      [],
      offerStockChanged,
      undefined,
      'customer',
    );

    return updated.length > 0;
  }

  erasePersonalData(): Promise<number> {
    const now = new Date();
    return eraseOrderPersonalData(this.db, now, [
      isNull(order.userId),
      lt(order.updatedAt, personalDataCutoff(now)),
    ]);
  }
}
