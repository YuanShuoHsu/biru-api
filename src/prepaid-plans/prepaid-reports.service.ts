import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  eq,
  isNotNull,
  lt,
  ne,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { roundMoney } from '../common/utils/money.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { prepaidTicket } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  COUNTED_AT,
  isConfirmedRefund,
  isCountedOrder,
} from '../orders/counted-orders.js';
import { reportPeriod } from '../points/report-period.js';

import { TICKET_CURRENCY } from './prepaid-redemptions.js';
import type {
  PrepaidReportFiguresDto,
  PrepaidReportResponseDto,
  PrepaidReportRowDto,
} from './dto/prepaid-report.dto.js';

const sumWhere = (value: SQLWrapper, where: SQL) =>
  sql<number>`COALESCE(SUM(${value}) FILTER (WHERE ${where}), 0)`.mapWith(
    Number,
  );

const sumOf = <T>(rows: T[], valueOf: (row: T) => number) =>
  roundMoney(rows.reduce((sum, row) => sum + valueOf(row), 0));

@Injectable()
export class PrepaidReportsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private sales(month: string) {
    const { asOf, start } = reportPeriod(month);
    const inMonth = sql`${COUNTED_AT} >= ${start}`;
    const amount = sql`${orderItem.orderQuantity} * ${orderItem.unitPrice}`;

    return this.db
      .select({
        organizationId: order.sellerId,
        quantity: sumWhere(orderItem.orderQuantity, inMonth),
        amount: sumWhere(amount, inMonth),
        quantityToDate: sumWhere(orderItem.orderQuantity, sql`true`),
        amountToDate: sumWhere(amount, sql`true`),
      })
      .from(order)
      .innerJoin(orderItem, eq(orderItem.orderId, order.id))
      .where(
        and(
          isNotNull(order.prepaidPlanId),
          isNotNull(order.paymentDate),
          isCountedOrder,
          lt(COUNTED_AT, asOf),
        ),
      )
      .groupBy(order.sellerId);
  }

  private refunds(month: string) {
    const { asOf, start } = reportPeriod(month);
    const inMonth = sql`${refund.createdAt} >= ${start}`;
    const quantity = sql`(SELECT SUM((item.value ->> 'quantity')::int) FROM jsonb_array_elements(COALESCE(${refund.items}, '[]'::jsonb)) AS item)`;

    return this.db
      .select({
        organizationId: order.sellerId,
        quantity: sumWhere(quantity, inMonth),
        amount: sumWhere(refund.amount, inMonth),
        quantityToDate: sumWhere(quantity, sql`true`),
        amountToDate: sumWhere(refund.amount, sql`true`),
      })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .where(
        and(
          isNotNull(order.prepaidPlanId),
          isNotNull(order.paymentDate),
          isCountedOrder,
          isConfirmedRefund,
          lt(refund.createdAt, asOf),
        ),
      )
      .groupBy(order.sellerId);
  }

  // 隔天才取消的，原本的券仍是已核銷，另外補發一張；補發的時間就是扣回兌換的時間
  private redemptions(month: string) {
    const { asOf, start } = reportPeriod(month);
    const purchase = alias(order, 'purchase');
    const purchaseItem = alias(orderItem, 'purchase_item');
    const replacement = alias(prepaidTicket, 'replacement');

    const redeemed = (from?: SQL) =>
      sql`${prepaidTicket.redeemedAt} < ${asOf}${from ? sql` AND ${prepaidTicket.redeemedAt} >= ${from}` : sql``}`;
    const reversed = (from?: SQL) =>
      sql`${replacement.createdAt} < ${asOf}${from ? sql` AND ${replacement.createdAt} >= ${from}` : sql``}`;
    const net = (value: SQLWrapper, isPaid: SQL, from?: SQL) =>
      sql<number>`${sumWhere(value, sql`${isPaid} AND ${redeemed(from)}`)} - ${sumWhere(value, sql`${isPaid} AND ${reversed(from)}`)}`.mapWith(
        Number,
      );
    const isPaid = ne(prepaidTicket.type, 'gift');
    const isGift = eq(prepaidTicket.type, 'gift');
    const one = sql`1`;

    return this.db
      .select({
        sourceId: purchase.sellerId,
        consumerId: order.sellerId,
        quantity: net(one, isPaid, sql`${start}`),
        amount: net(purchaseItem.unitPrice, isPaid, sql`${start}`),
        quantityToDate: net(one, isPaid),
        amountToDate: net(purchaseItem.unitPrice, isPaid),
        giftQuantity: net(one, isGift, sql`${start}`),
      })
      .from(prepaidTicket)
      .innerJoin(purchase, eq(purchase.id, prepaidTicket.orderId))
      .innerJoin(purchaseItem, eq(purchaseItem.orderId, purchase.id))
      .innerJoin(orderItem, eq(orderItem.id, prepaidTicket.redemptionItemId))
      .innerJoin(order, eq(order.id, orderItem.orderId))
      .leftJoin(replacement, eq(replacement.replacesTicketId, prepaidTicket.id))
      .where(isNotNull(prepaidTicket.redeemedAt))
      .groupBy(purchase.sellerId, order.sellerId);
  }

  async getReport(month: string): Promise<PrepaidReportResponseDto> {
    const [organizations, sales, refunds, redemptions] = await Promise.all([
      this.db
        .select({ id: organization.id, name: organization.name })
        .from(organization)
        .orderBy(asc(organization.name), asc(organization.id)),
      this.sales(month),
      this.refunds(month),
      this.redemptions(month),
    ]);

    const rows = organizations.map(({ id, name }): PrepaidReportRowDto => {
      const sold = sales.find((row) => row.organizationId === id);
      const refunded = refunds.find((row) => row.organizationId === id);
      const ownRedeemed = redemptions.filter((row) => row.sourceId === id);
      const redeemedHere = redemptions.filter((row) => row.consumerId === id);
      const redeemedAtOtherStoresAmount = sumOf(
        ownRedeemed.filter(({ consumerId }) => consumerId !== id),
        ({ amount }) => amount,
      );
      const otherStoresRedeemedHereAmount = sumOf(
        redeemedHere.filter(({ sourceId }) => sourceId !== id),
        ({ amount }) => amount,
      );

      return {
        organizationId: id,
        organizationName: name,
        soldQuantity: sold?.quantity ?? 0,
        soldAmount: sold?.amount ?? 0,
        redeemedQuantity: sumOf(ownRedeemed, ({ quantity }) => quantity),
        redeemedAmount: sumOf(ownRedeemed, ({ amount }) => amount),
        refundedQuantity: refunded?.quantity ?? 0,
        refundedAmount: refunded?.amount ?? 0,
        outstandingQuantity:
          (sold?.quantityToDate ?? 0) -
          (refunded?.quantityToDate ?? 0) -
          sumOf(ownRedeemed, ({ quantityToDate }) => quantityToDate),
        outstandingAmount: roundMoney(
          (sold?.amountToDate ?? 0) -
            (refunded?.amountToDate ?? 0) -
            sumOf(ownRedeemed, ({ amountToDate }) => amountToDate),
        ),
        giftRedeemedQuantity: sumOf(
          redeemedHere,
          ({ giftQuantity }) => giftQuantity,
        ),
        redeemedAtOtherStoresAmount,
        otherStoresRedeemedHereAmount,
        crossStoreNetAmount: roundMoney(
          redeemedAtOtherStoresAmount - otherStoresRedeemedHereAmount,
        ),
      };
    });

    const totalOf = (key: keyof PrepaidReportFiguresDto) =>
      sumOf(rows, (row) => row[key]);

    return {
      month,
      currency: TICKET_CURRENCY,
      total: {
        soldQuantity: totalOf('soldQuantity'),
        soldAmount: totalOf('soldAmount'),
        redeemedQuantity: totalOf('redeemedQuantity'),
        redeemedAmount: totalOf('redeemedAmount'),
        refundedQuantity: totalOf('refundedQuantity'),
        refundedAmount: totalOf('refundedAmount'),
        outstandingQuantity: totalOf('outstandingQuantity'),
        outstandingAmount: totalOf('outstandingAmount'),
        giftRedeemedQuantity: totalOf('giftRedeemedQuantity'),
      },
      rows,
    };
  }
}
