import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import {
  and,
  asc,
  count,
  eq,
  isNotNull,
  isNull,
  inArray,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { TICKET_CRON_ENABLED } from '../common/constants/cron.js';
import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import { order, orderItem } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  prepaidPurchase,
  prepaidTicket,
  type PrepaidTicket,
  type PrepaidTicketStatus,
  type PrepaidTicketType,
} from '../db/schema/prepaid-plans.js';
import {
  refund,
  type Refund,
  type RefundChannel,
} from '../db/schema/refunds.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderRefundDto } from '../ecpay/dto/order-refund.dto.js';
import { badRequestError, conflictError } from '../ecpay/refund-errors.js';
import { EcpayOrderRefundService } from '../ecpay/services/ecpay-order-refund.service.js';
import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';
import { buildRefundPlan } from '../ecpay/utils/refund-plan.js';
import { isConfirmedRefund } from '../orders/counted-orders.js';
import { notFoundError } from '../orders/order-errors.js';

import type {
  CreatePrepaidRefundDto,
  PrepaidRefundPreviewDto,
} from './dto/prepaid-refund.dto.js';
import { findTicketStatus } from './find-ticket-status.js';
import { REDEEMABLE_TICKET, TICKET_CURRENCY } from './prepaid-redemptions.js';
import { ISSUE_STOPPED } from './prepaid-ticket-issue.service.js';

const RETRY_INTERVAL_MS = 5 * 60 * 1000;
// 綠界的票券狀態最晚隔天更新，過了還是未使用就代表真的沒退
const UNCERTAIN_MS = 2 * DAY_MS;
const BATCH_SIZE = 20;
const BACK_OFFICE_REASON = '在綠界後台退券';

const NOT_GIFT = ne(prepaidTicket.type, 'gift');

const REFUNDED_AT_ECPAY = and(
  eq(prepaidTicket.type, 'paid'),
  eq(prepaidTicket.status, 'refunded'),
  isNull(prepaidTicket.refundId),
)!;

const VOIDABLE_GIFT = and(
  eq(prepaidTicket.type, 'gift'),
  eq(prepaidTicket.status, 'unused'),
  isNull(prepaidTicket.redemptionItemId),
)!;

const inSets = (setNumbers?: number[]): SQL | undefined =>
  setNumbers && inArray(prepaidTicket.setNumber, setNumbers);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// 保管期滿後款項已撥給店家，綠界只改票券狀態，要由店家自行退給客人
const refundChannelOf = (escrowExpiresOn: string | null): RefundChannel =>
  escrowExpiresOn && escrowExpiresOn < platformDateString(new Date())
    ? 'manual'
    : 'ecpay';

type AssertRefundAllowed = (
  tx: Pick<DrizzleDB, 'execute' | 'select'>,
  channels: RefundChannel[],
) => Promise<void>;

@Injectable()
export class PrepaidTicketRefundService {
  private readonly logger = new Logger(PrepaidTicketRefundService.name);
  private running = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayTicketService: EcpayTicketService,
    private readonly ecpayOrderRefundService: EcpayOrderRefundService,
  ) {}

  async preview(
    orderId: string,
    setNumbers?: number[],
  ): Promise<PrepaidRefundPreviewDto> {
    const { escrowExpiresOn, isIssueStopped, issuedAt } =
      await this.findPurchase(orderId);
    if (!issuedAt && !isIssueStopped)
      throw conflictError('prepaidTicketsIssuing');

    const { total, unitPrice } = await this.findSoldTickets(this.db, orderId);
    if (!issuedAt)
      return {
        amount: Math.round(Number(total)),
        currency: TICKET_CURRENCY,
        manualAmount: 0,
        quantity: 0,
        reservedQuantity: 0,
        sets: [],
        voidedGiftQuantity: 0,
      };

    const quantityOf = async (where: SQL) => {
      const [{ quantity }] = await this.db
        .select({ quantity: count() })
        .from(prepaidTicket)
        .where(
          and(eq(prepaidTicket.orderId, orderId), inSets(setNumbers), where),
        );

      return quantity;
    };
    const refundable = and(NOT_GIFT, REDEEMABLE_TICKET)!;
    const [sets, quantity, replacements, reservedQuantity, voidedGiftQuantity] =
      await Promise.all([
        this.db
          .select({
            setNumber: prepaidTicket.setNumber,
            quantity: sql<number>`(COUNT(*) FILTER (WHERE ${refundable}))::int`,
          })
          .from(prepaidTicket)
          .where(eq(prepaidTicket.orderId, orderId))
          .groupBy(prepaidTicket.setNumber)
          .orderBy(asc(prepaidTicket.setNumber)),
        quantityOf(refundable),
        quantityOf(
          and(eq(prepaidTicket.type, 'replacement'), REDEEMABLE_TICKET)!,
        ),
        quantityOf(
          and(
            NOT_GIFT,
            isNotNull(prepaidTicket.redemptionItemId),
            isNull(prepaidTicket.redeemedAt),
          )!,
        ),
        quantityOf(
          and(VOIDABLE_GIFT, this.inSameSet(this.db, orderId, refundable))!,
        ),
      ]);
    const manualQuantity =
      refundChannelOf(escrowExpiresOn) === 'manual' ? quantity : replacements;

    return {
      amount: quantity * Number(unitPrice),
      currency: TICKET_CURRENCY,
      manualAmount: manualQuantity * Number(unitPrice),
      quantity,
      reservedQuantity,
      sets: sets.map((set) => ({
        ...set,
        amount: set.quantity * Number(unitPrice),
      })),
      voidedGiftQuantity,
    };
  }

  async refund(
    orderId: string,
    dto: CreatePrepaidRefundDto,
    operatorId?: string,
    assertAllowed?: AssertRefundAllowed,
  ): Promise<OrderRefundDto[]> {
    const { issuedAt, organizationSlug } = await this.findPurchase(orderId);
    if (!issuedAt)
      return [
        await this.ecpayOrderRefundService.refundOrder(
          organizationSlug,
          orderId,
          { reason: dto.reason, reasonCode: dto.reasonCode },
          operatorId,
          undefined,
          true,
        ),
      ];

    const ids = await this.createRefunds(
      orderId,
      and(NOT_GIFT, REDEEMABLE_TICKET, inSets(dto.setNumbers))!,
      { operatorId, reason: dto.reason, reasonCode: dto.reasonCode },
      assertAllowed,
    );
    if (!ids.length) throw badRequestError('nothingToRefund');

    const errors: string[] = [];
    for (const id of ids) errors.push(...(await this.process(id)));

    const refunds = (
      await this.ecpayOrderRefundService.findByOrder(organizationSlug, orderId)
    ).filter(({ id }) => ids.includes(id));
    if (!refunds.length)
      throw conflictError('prepaidRefundRejected', { reason: errors[0] ?? '' });

    return refunds;
  }

  private inSameSet(
    db: Pick<DrizzleDB, 'selectDistinct'>,
    orderId: string,
    where: SQL,
  ): SQL {
    return inArray(
      prepaidTicket.setNumber,
      db
        .selectDistinct({ setNumber: prepaidTicket.setNumber })
        .from(prepaidTicket)
        .where(and(eq(prepaidTicket.orderId, orderId), where)),
    );
  }

  private async findPurchase(orderId: string) {
    const [found] = await this.db
      .select({
        escrowExpiresOn: prepaidPurchase.escrowExpiresOn,
        isIssueStopped: sql<boolean>`${ISSUE_STOPPED}`,
        issuedAt: prepaidPurchase.issuedAt,
        organizationSlug: organization.slug,
      })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(eq(order.id, orderId));
    if (!found) throw notFoundError('orderNotFound');

    return found;
  }

  private async findSoldTickets(
    db: Pick<DrizzleDB, 'select'>,
    orderId: string,
  ) {
    const [found] = await db
      .select({
        discount: orderItem.discount,
        id: orderItem.id,
        menuItemName: orderItem.menuItemName,
        orderQuantity: orderItem.orderQuantity,
        total: order.total,
        unitPrice: orderItem.unitPrice,
      })
      .from(orderItem)
      .innerJoin(order, eq(order.id, orderItem.orderId))
      .where(eq(orderItem.orderId, orderId));

    return found;
  }

  private async planRefund(
    db: Pick<DrizzleDB, 'select'>,
    orderId: string,
    quantity: number,
    previousWhere?: SQL,
  ) {
    const { total, ...item } = await this.findSoldTickets(db, orderId);
    const previous = await db
      .select({ amount: refund.amount, items: refund.items })
      .from(refund)
      .where(and(eq(refund.orderId, orderId), previousWhere));
    const { amount, isFull, items } = buildRefundPlan(
      { items: [item], total },
      previous,
      [{ orderItemId: item.id, quantity }],
    );

    return {
      amount: String(amount),
      items,
      scope: isFull ? ('full' as const) : ('partial' as const),
    };
  }

  // 補發的券在綠界已經核銷，款項在店家手上，和還在保管中的分成兩筆退款
  private async createRefunds(
    orderId: string,
    where: SQL,
    details: Pick<Partial<Refund>, 'operatorId' | 'reason' | 'reasonCode'>,
    assertAllowed?: AssertRefundAllowed,
  ): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          escrowExpiresOn: prepaidPurchase.escrowExpiresOn,
          paymentDate: order.paymentDate,
        })
        .from(order)
        .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
        .where(eq(order.id, orderId))
        .for('update');
      if (!locked?.paymentDate) throw conflictError('notPaid');

      const tickets = await tx
        .select({
          id: prepaidTicket.id,
          setNumber: prepaidTicket.setNumber,
          type: prepaidTicket.type,
        })
        .from(prepaidTicket)
        .where(and(eq(prepaidTicket.orderId, orderId), where))
        .orderBy(asc(prepaidTicket.id))
        .for('update');

      const channelOf = (type: PrepaidTicketType) =>
        type === 'replacement'
          ? 'manual'
          : refundChannelOf(locked.escrowExpiresOn);
      if (tickets.length)
        await assertAllowed?.(
          tx,
          tickets.map(({ type }) => channelOf(type)),
        );

      const created: string[] = [];
      for (const type of ['paid', 'replacement'] as const) {
        const ids = tickets
          .filter((ticket) => ticket.type === type)
          .map(({ id }) => id);
        if (!ids.length) continue;

        const refundId = randomUUID();
        await tx.insert(refund).values({
          id: refundId,
          orderId,
          ...details,
          ...(await this.planRefund(tx, orderId, ids.length)),
          channel: channelOf(type),
        });
        await tx
          .update(prepaidTicket)
          .set({ refundId })
          .where(inArray(prepaidTicket.id, ids));
        created.push(refundId);
      }

      if (created.length)
        await tx
          .update(prepaidTicket)
          .set({ refundId: created[0] })
          .where(
            and(
              eq(prepaidTicket.orderId, orderId),
              VOIDABLE_GIFT,
              isNull(prepaidTicket.refundId),
              inArray(prepaidTicket.setNumber, [
                ...new Set(tickets.map(({ setNumber }) => setNumber)),
              ]),
            ),
          );

      return created;
    });
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !TICKET_CRON_ENABLED })
  async processUnfinished(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      const unfinished = await this.db
        .selectDistinct({ id: refund.id })
        .from(refund)
        .innerJoin(prepaidTicket, eq(prepaidTicket.refundId, refund.id))
        .where(eq(refund.status, 'pending'))
        .limit(BATCH_SIZE);
      const external = await this.db
        .selectDistinct({ orderId: prepaidTicket.orderId })
        .from(prepaidTicket)
        .where(REFUNDED_AT_ECPAY)
        .limit(BATCH_SIZE);

      for (const { id } of unfinished) await this.processQuietly(id);
      for (const { orderId } of external)
        try {
          const ids = await this.createRefunds(orderId, REFUNDED_AT_ECPAY, {
            reason: BACK_OFFICE_REASON,
            reasonCode: 'other',
          });
          for (const id of ids) await this.process(id);
        } catch (error) {
          this.logger.error(`綠界後台退券補登失敗：訂單 ${orderId}`, error);
        }
    } finally {
      this.running = false;
    }
  }

  private async processQuietly(refundId: string): Promise<void> {
    try {
      await this.process(refundId);
    } catch (error) {
      this.logger.error(`預購券退款 ${refundId} 處理失敗，稍後重試`, error);
    }
  }

  // 回傳綠界拒絕的原因
  private async process(refundId: string): Promise<string[]> {
    const tickets = await this.db
      .select({ id: prepaidTicket.id })
      .from(prepaidTicket)
      .where(
        and(
          eq(prepaidTicket.refundId, refundId),
          eq(prepaidTicket.status, 'unused'),
          NOT_GIFT,
        ),
      )
      .orderBy(asc(prepaidTicket.id));

    const errors: string[] = [];
    for (const { id } of tickets) {
      const error = await this.refundTicket(id);
      if (error) errors.push(error);
    }

    if (await this.finish(refundId))
      // 沒做完的由退款補正排程接手
      await this.ecpayOrderRefundService
        .settleRefund(refundId)
        .catch((error: unknown) =>
          this.logger.error(
            `預購券退款 ${refundId} 的後續處理失敗，待補正`,
            error,
          ),
        );

    return errors;
  }

  private async refundTicket(id: string): Promise<string | null> {
    const now = new Date();
    const [ticket] = await this.db
      .update(prepaidTicket)
      .set({
        // 在送出前記下時間，之後被拒絕才分得出是不是上次其實已經退成功
        refundRequestedAt: sql`COALESCE(${prepaidTicket.refundRequestedAt}, ${now.toISOString()}::timestamp)`,
        settleCheckedAt: now,
      })
      .where(
        and(
          eq(prepaidTicket.id, id),
          eq(prepaidTicket.status, 'unused'),
          isNotNull(prepaidTicket.refundId),
          or(
            isNull(prepaidTicket.settleCheckedAt),
            lt(
              prepaidTicket.settleCheckedAt,
              new Date(now.getTime() - RETRY_INTERVAL_MS),
            ),
          ),
        ),
      )
      .returning();
    if (!ticket) return null;

    try {
      const { error, status } = await this.sendRefund(ticket, now);
      await this.db
        .update(prepaidTicket)
        .set({
          settleCheckedAt: null,
          settleError: error,
          status,
          ...(status !== 'refunded' && {
            refundId: null,
            refundRequestedAt: null,
          }),
        })
        .where(eq(prepaidTicket.id, id));

      return error;
    } catch (error) {
      this.logger.error(`預購券 ${id} 退券結果不明，稍後重試`, error);
      await this.db
        .update(prepaidTicket)
        .set({ settleError: messageOf(error) })
        .where(eq(prepaidTicket.id, id));

      return null;
    }
  }

  private async sendRefund(
    ticket: PrepaidTicket,
    now: Date,
  ): Promise<{ error: string | null; status: PrepaidTicketStatus }> {
    if (ticket.type === 'replacement')
      return { error: null, status: 'refunded' };
    if (!ticket.ticketNo)
      throw new Error(`Prepaid ticket ${ticket.id} has no ticket no`);

    try {
      await this.ecpayTicketService.refund(ticket.ticketNo);

      return { error: null, status: 'refunded' };
    } catch (error) {
      if (!(error instanceof EcpayRejectedError)) throw error;

      const status = await findTicketStatus(
        this.db,
        this.ecpayTicketService,
        ticket,
      );
      if (status === 'refunded') return { error: null, status };

      const requestedAt = ticket.refundRequestedAt?.getTime() ?? now.getTime();
      const isRetry = requestedAt < now.getTime();
      if (
        status === 'unused' &&
        isRetry &&
        requestedAt > now.getTime() - UNCERTAIN_MS
      )
        throw error;

      this.logger.error(
        `綠界拒絕退券：預購券 ${ticket.id}（${error.message}，綠界上的狀態是 ${status}）`,
      );

      return { error: error.message, status };
    }
  }

  // 全部的券都有結果才算出實際退款金額；一張都沒退成就刪掉這筆退款
  private async finish(refundId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [created] = await tx
        .select({
          channel: refund.channel,
          orderId: refund.orderId,
          status: refund.status,
        })
        .from(refund)
        .where(eq(refund.id, refundId))
        .for('update');
      if (created?.status !== 'pending') return false;

      const tickets = await tx
        .select({ status: prepaidTicket.status })
        .from(prepaidTicket)
        .where(and(eq(prepaidTicket.refundId, refundId), NOT_GIFT));
      if (tickets.some(({ status }) => status === 'unused')) return false;
      const quantity = tickets.filter(
        ({ status }) => status === 'refunded',
      ).length;
      if (!quantity) {
        await tx.delete(refund).where(eq(refund.id, refundId));

        return false;
      }

      const [purchase] = await tx
        .select({ escrowExpiresOn: prepaidPurchase.escrowExpiresOn })
        .from(prepaidPurchase)
        .where(eq(prepaidPurchase.orderId, created.orderId));
      await tx
        .update(refund)
        .set({
          ...(await this.planRefund(
            tx,
            created.orderId,
            quantity,
            isConfirmedRefund,
          )),
          // 重試期間可能剛好過了保管期
          channel:
            created.channel === 'manual'
              ? 'manual'
              : refundChannelOf(purchase.escrowExpiresOn),
          status: 'refunded',
        })
        .where(eq(refund.id, refundId));
      await tx
        .update(prepaidTicket)
        .set({ status: 'invalid' })
        .where(
          and(
            eq(prepaidTicket.orderId, created.orderId),
            VOIDABLE_GIFT,
            this.inSameSet(
              tx,
              created.orderId,
              and(
                eq(prepaidTicket.refundId, refundId),
                eq(prepaidTicket.status, 'refunded'),
              )!,
            ),
          ),
        );

      return true;
    });
  }
}
