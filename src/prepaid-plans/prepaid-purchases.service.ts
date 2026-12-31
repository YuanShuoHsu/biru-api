import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  ilike,
  isNotNull,
  isNull,
  ne,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  orderByDirection,
  type NullsAs,
} from '../common/utils/data-grid-sort.js';
import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  prepaidPlan,
  prepaidPurchase,
  prepaidTicket,
} from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { isConfirmedRefund, isCountedOrder } from '../orders/counted-orders.js';
import { notFoundError } from '../orders/order-errors.js';

import {
  PREPAID_PURCHASE_DATE_FILTER_FIELDS,
  PREPAID_PURCHASE_ENUM_FILTER_FIELDS,
  PREPAID_PURCHASE_NUMBER_FILTER_FIELDS,
  PREPAID_PURCHASE_STRING_FILTER_FIELDS,
  type PrepaidIssueStatus,
  type PrepaidPurchaseListResponseDto,
  type PrepaidPurchaseQueryDto,
  type PurchasedPrepaidTicketDto,
} from './dto/prepaid-purchase.dto.js';
import { REDEEMABLE_TICKET } from './prepaid-redemptions.js';
import { ISSUE_STOPPED } from './prepaid-ticket-issue.service.js';

const SORT_NULLS: Partial<Record<string, NullsAs>> = {
  confirmationNumber: 'last',
  userEmail: 'last',
  userName: 'last',
};

const PURCHASED_AT = sql<Date>`${order.paymentDate}`.mapWith(order.paymentDate);

const ticketCount = (where: SQL) =>
  sql<number>`(SELECT COUNT(*) FROM ${prepaidTicket} WHERE ${prepaidTicket.orderId} = ${prepaidPurchase.orderId} AND ${where})`.mapWith(
    Number,
  );

const IS_RESERVED = and(
  isNotNull(prepaidTicket.redemptionItemId),
  isNull(prepaidTicket.redeemedAt),
)!;

const USABLE_QUANTITY = ticketCount(REDEEMABLE_TICKET);
const REFUNDABLE_QUANTITY = ticketCount(
  and(ne(prepaidTicket.type, 'gift'), REDEEMABLE_TICKET)!,
);

export const IS_REFUNDABLE = sql<boolean>`CASE WHEN ${prepaidPurchase.issuedAt} IS NULL THEN ${ISSUE_STOPPED} AND ${prepaidPurchase.refundId} IS NULL ELSE ${REFUNDABLE_QUANTITY} > 0 END`;

const ISSUE_STATUS = sql<PrepaidIssueStatus>`CASE
  WHEN ${prepaidPurchase.issuedAt} IS NOT NULL THEN 'issued'
  WHEN ${prepaidPurchase.refundId} IN (SELECT ${refund.id} FROM ${refund} WHERE ${isConfirmedRefund}) THEN 'refunded'
  WHEN ${prepaidPurchase.refundId} IS NOT NULL THEN 'refunding'
  WHEN ${ISSUE_STOPPED} THEN 'failed'
  ELSE 'issuing' END`;

@Injectable()
export class PrepaidPurchasesService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  // 會員資料只給有往來的門市看，也就是在本店用過的；organizationId 為 null 時是平台管理員
  private visibleTo(organizationId: string | null) {
    const redemption = alias(order, 'redemption');

    return and(
      isNotNull(order.paymentDate),
      isCountedOrder,
      organizationId === null
        ? undefined
        : exists(
            this.db
              .select({ id: prepaidTicket.id })
              .from(prepaidTicket)
              .innerJoin(
                orderItem,
                eq(orderItem.id, prepaidTicket.redemptionItemId),
              )
              .innerJoin(redemption, eq(redemption.id, orderItem.orderId))
              .where(
                and(
                  eq(prepaidTicket.orderId, prepaidPurchase.orderId),
                  eq(redemption.sellerId, organizationId),
                ),
              ),
          ),
    );
  }

  async findAll(
    organizationSlug: string | null,
    {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    }: PrepaidPurchaseQueryDto = {},
  ): Promise<PrepaidPurchaseListResponseDto> {
    const organizationId =
      organizationSlug === null
        ? null
        : await getOrganizationIdBySlug(this.db, organizationSlug);

    const soldQuantity = orderItem.orderQuantity;
    const fieldMap: Record<string, Column | SQL> = {
      confirmationNumber: order.confirmationNumber,
      issueStatus: ISSUE_STATUS,
      purchasedAt: order.paymentDate,
      soldQuantity,
      usableQuantity: USABLE_QUANTITY,
      userEmail: user.email,
      userName: user.name,
    };

    const where = and(
      this.visibleTo(organizationId),
      filterField === 'planName' && filterOperator
        ? buildLocalizedTextFilterCondition(
            prepaidPlan.name,
            filterOperator,
            filterValue,
          )
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              PREPAID_PURCHASE_STRING_FILTER_FIELDS,
              PREPAID_PURCHASE_DATE_FILTER_FIELDS,
              PREPAID_PURCHASE_ENUM_FILTER_FIELDS,
              PREPAID_PURCHASE_NUMBER_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        enumFields: PREPAID_PURCHASE_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(user.email, `%${escapeLike(value)}%`),
          ilike(user.name, `%${escapeLike(value)}%`),
          buildLocalizedTextFilterCondition(
            prepaidPlan.name,
            'contains',
            value,
          ),
          ilike(order.confirmationNumber, `%${escapeLike(value)}%`),
          ilike(localTimeText(order.paymentDate), `%${escapeLike(value)}%`),
        ],
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          orderId: prepaidPurchase.orderId,
          confirmationNumber: order.confirmationNumber,
          userName: user.name,
          userEmail: user.email,
          planName: prepaidPlan.name,
          unitPrice: orderItem.unitPrice,
          soldQuantity,
          giftQuantity: prepaidPurchase.giftQuantity,
          usableQuantity: USABLE_QUANTITY,
          reservedQuantity: ticketCount(IS_RESERVED),
          purchasedAt: PURCHASED_AT,
          issuedAt: prepaidPurchase.issuedAt,
          issueStatus: ISSUE_STATUS,
          issueError: sql<
            string | null
          >`CASE WHEN ${prepaidPurchase.issuedAt} IS NULL THEN ${prepaidPurchase.issueError} END`,
          escrowExpiresOn: prepaidPurchase.escrowExpiresOn,
          refundable: sql<boolean>`${organizationId === null} AND ${IS_REFUNDABLE}`,
        })
        .from(prepaidPurchase)
        .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
        .innerJoin(orderItem, eq(orderItem.orderId, order.id))
        .innerJoin(prepaidPlan, eq(prepaidPlan.id, order.prepaidPlanId))
        .leftJoin(user, eq(user.id, order.userId))
        .where(where)
        .orderBy(
          ...(sortBy
            ? [
                orderByDirection(
                  fieldMap[sortBy],
                  sortDirection,
                  SORT_NULLS[sortBy],
                ),
              ]
            : []),
          desc(order.paymentDate),
          desc(prepaidPurchase.orderId),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(prepaidPurchase)
        .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
        .innerJoin(orderItem, eq(orderItem.orderId, order.id))
        .innerJoin(prepaidPlan, eq(prepaidPlan.id, order.prepaidPlanId))
        .leftJoin(user, eq(user.id, order.userId))
        .where(where),
    ]);

    return { data, total };
  }

  async findTickets(
    organizationSlug: string | null,
    orderId: string,
  ): Promise<PurchasedPrepaidTicketDto[]> {
    const organizationId =
      organizationSlug === null
        ? null
        : await getOrganizationIdBySlug(this.db, organizationSlug);
    const [purchase] = await this.db
      .select({ orderId: prepaidPurchase.orderId })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .where(
        and(
          eq(prepaidPurchase.orderId, orderId),
          this.visibleTo(organizationId),
        ),
      );
    if (!purchase) throw notFoundError('orderNotFound');

    const replacement = alias(prepaidTicket, 'replacement');

    const tickets = await this.db
      .select({
        id: prepaidTicket.id,
        setNumber: prepaidTicket.setNumber,
        type: prepaidTicket.type,
        status: prepaidTicket.status,
        isRefunding: sql<boolean>`${prepaidTicket.refundId} IS NOT NULL AND ${prepaidTicket.status} = 'unused'`,
        isReplaced: sql<boolean>`${replacement.id} IS NOT NULL`,
        isReserved: sql<boolean>`${IS_RESERVED}`,
        ticketNo: prepaidTicket.ticketNo,
        settleError: prepaidTicket.settleError,
        confirmationNumber: order.confirmationNumber,
        organizationId: organization.id,
        organizationName: organization.name,
        redeemedAt: prepaidTicket.redeemedAt,
        redemptionOrderId: order.id,
      })
      .from(prepaidTicket)
      .leftJoin(replacement, eq(replacement.replacesTicketId, prepaidTicket.id))
      .leftJoin(orderItem, eq(orderItem.id, prepaidTicket.redemptionItemId))
      .leftJoin(order, eq(order.id, orderItem.orderId))
      .leftJoin(organization, eq(organization.id, order.sellerId))
      .where(eq(prepaidTicket.orderId, orderId))
      .orderBy(
        asc(prepaidTicket.setNumber),
        asc(prepaidTicket.type),
        asc(prepaidTicket.ticketNo),
        asc(prepaidTicket.id),
      );

    return tickets.map(
      ({
        confirmationNumber,
        organizationId,
        organizationName,
        redeemedAt,
        redemptionOrderId,
        ...ticket
      }) => ({
        ...ticket,
        redemption:
          redemptionOrderId && organizationId && organizationName
            ? {
                orderId: redemptionOrderId,
                confirmationNumber,
                organizationId,
                organizationName,
                redeemedAt,
              }
            : null,
      }),
    );
  }
}
