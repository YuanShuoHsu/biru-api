import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import { catalogItem } from '../db/schema/catalog.js';
import type { Language } from '../db/schema/enums.js';
import { order } from '../db/schema/orders.js';
import {
  prepaidPlan,
  prepaidPurchase,
  prepaidTicket,
} from '../db/schema/prepaid-plans.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  findSelfRefundPausedUntil,
  PAUSE_AFTER_REFUNDS,
} from '../ecpay/self-refunds.js';
import type { CreatePrepaidPurchaseDto } from '../orders/dto/create-prepaid-purchase.dto.js';
import type { CreateOrderResponseDto } from '../orders/dto/order-response.dto.js';
import { orderAccessToken } from '../orders/order-access-token.js';
import { OrdersService } from '../orders/orders.service.js';
import { findVouchersViewedAt } from '../vouchers/vouchers-viewed-at.js';

import type {
  CreatePrepaidPlanDto,
  UpdatePrepaidPlanDto,
} from './dto/create-prepaid-plan.dto.js';
import type {
  MyPrepaidPurchaseResponseDto,
  PrepaidPlanListResponseDto,
  PrepaidPlanResponseDto,
  PrepaidPurchasePauseDto,
  PublicPrepaidPlanListResponseDto,
} from './dto/prepaid-plan-response.dto.js';
import { isNewPurchase } from './new-purchases.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './prepaid-plan-errors.js';
import { IS_REFUNDABLE } from './prepaid-purchases.service.js';
import {
  maxPrepaidSetQuantity,
  TICKET_CURRENCY,
} from './prepaid-redemptions.js';
import { PrepaidSettingsService } from './prepaid-settings.service.js';
import { isIssueOverdue } from './prepaid-ticket-issue.service.js';
import { findRedemptionStores } from './redemption-stores.js';

@Injectable()
export class PrepaidPlansService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ordersService: OrdersService,
    private readonly prepaidSettingsService: PrepaidSettingsService,
  ) {}

  private async find(where?: SQL): Promise<PrepaidPlanResponseDto[]> {
    const plans = await this.db
      .select({
        id: prepaidPlan.id,
        name: prepaidPlan.name,
        catalogItem: {
          id: catalogItem.id,
          name: catalogItem.name,
          imageUrl: catalogItem.image,
        },
        isCatalogItemDiscontinued: catalogItem.discontinued,
        paidQuantity: prepaidPlan.paidQuantity,
        giftQuantity: prepaidPlan.giftQuantity,
        unitPrice: prepaidPlan.unitPrice,
        isActive: prepaidPlan.isActive,
        createdAt: prepaidPlan.createdAt,
        updatedAt: prepaidPlan.updatedAt,
      })
      .from(prepaidPlan)
      .innerJoin(catalogItem, eq(catalogItem.id, prepaidPlan.catalogItemId))
      .where(where)
      .orderBy(desc(prepaidPlan.createdAt), asc(prepaidPlan.id));

    const stores = await findRedemptionStores(
      this.db,
      plans.map((plan) => plan.catalogItem.id),
    );

    return plans.map((plan) => ({
      ...plan,
      currency: TICKET_CURRENCY,
      maxSetQuantity: maxPrepaidSetQuantity(plan.paidQuantity),
      redemptionStores: stores.get(plan.catalogItem.id) ?? [],
    }));
  }

  async findAll(): Promise<PrepaidPlanListResponseDto> {
    const data = await this.find();

    return { data, total: data.length };
  }

  async findOne(id: string): Promise<PrepaidPlanResponseDto> {
    const [found] = await this.find(eq(prepaidPlan.id, id));
    if (!found) throw notFoundError('notFound');

    return found;
  }

  async create({
    unitPrice,
    ...dto
  }: CreatePrepaidPlanDto): Promise<PrepaidPlanResponseDto> {
    const item = await this.db.query.catalogItem.findFirst({
      where: eq(catalogItem.id, dto.catalogItemId),
      columns: { discontinued: true, ownerOrganizationId: true },
    });
    // 券在所有門市都能兌換，單店獨家的品項別的門市沒有
    if (!item || item.ownerOrganizationId)
      throw badRequestError('catalogItemNotFound');
    if (item.discontinued) throw badRequestError('catalogItemDiscontinued');

    const id = randomUUID();
    await this.db
      .insert(prepaidPlan)
      .values({ id, ...dto, unitPrice: unitPrice.toFixed(2) });

    return this.findOne(id);
  }

  async update(
    id: string,
    { unitPrice, ...dto }: UpdatePrepaidPlanDto,
  ): Promise<PrepaidPlanResponseDto> {
    const [updated] = await this.db
      .update(prepaidPlan)
      .set({
        ...dto,
        updatedAt: new Date(),
        ...(unitPrice !== undefined && { unitPrice: unitPrice.toFixed(2) }),
      })
      .where(eq(prepaidPlan.id, id))
      .returning({ id: prepaidPlan.id });
    if (!updated) throw notFoundError('notFound');

    return this.findOne(id);
  }

  async remove(id: string): Promise<void> {
    const [deleted] = await this.db
      .delete(prepaidPlan)
      .where(eq(prepaidPlan.id, id))
      .returning({ id: prepaidPlan.id })
      .catch((error: unknown) => {
        if (isForeignKeyViolation(error)) throw conflictError('inUse');
        throw error;
      });
    if (!deleted) throw notFoundError('notFound');
  }

  private async findPurchasable(
    planId?: string,
  ): Promise<PrepaidPlanResponseDto[]> {
    const plans = await this.find(
      and(
        planId ? eq(prepaidPlan.id, planId) : undefined,
        eq(prepaidPlan.isActive, true),
        eq(catalogItem.discontinued, false),
      ),
    );

    return plans.filter(({ redemptionStores }) => redemptionStores.length);
  }

  async findPublic(): Promise<PublicPrepaidPlanListResponseDto> {
    const seller = await this.prepaidSettingsService.findSeller();
    const data = seller ? await this.findPurchasable() : [];

    return { data, sellerSlug: seller?.slug ?? null, total: data.length };
  }

  async purchase(
    planId: string,
    dto: CreatePrepaidPurchaseDto,
    userId: string,
    locale: Language,
    idempotencyKey: string | null,
  ): Promise<CreateOrderResponseDto> {
    const [seller, [plan]] = await Promise.all([
      this.prepaidSettingsService.findSeller(),
      this.findPurchasable(planId),
    ]);
    if (!seller || !plan) throw badRequestError('unavailable');

    const { pausedUntil } = await this.findPause(userId);
    if (pausedUntil)
      throw badRequestError('purchasePaused', {
        date: new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium',
          timeZone: PLATFORM_TIMEZONE,
          timeStyle: 'short',
        }).format(pausedUntil),
        max: PAUSE_AFTER_REFUNDS,
      });

    const created = await this.ordersService.createPrepaidPurchase(
      seller.id,
      plan,
      dto,
      userId,
      locale,
      idempotencyKey,
    );

    return { ...created, accessToken: orderAccessToken(created.id) };
  }

  async findPause(userId: string): Promise<PrepaidPurchasePauseDto> {
    return {
      pausedUntil: await findSelfRefundPausedUntil(
        this.db,
        'prepaid',
        eq(order.userId, userId),
      ),
    };
  }

  async findMine(userId: string): Promise<MyPrepaidPurchaseResponseDto[]> {
    const viewedAt = await findVouchersViewedAt(this.db, userId);
    const purchases = await this.db
      .select({
        orderId: prepaidPurchase.orderId,
        planName: prepaidPlan.name,
        catalogItem: { id: catalogItem.id, name: catalogItem.name },
        paymentDate: order.paymentDate,
        orderDate: order.orderDate,
        confirmationNumber: order.confirmationNumber,
        issuedAt: prepaidPurchase.issuedAt,
        isNew: sql<boolean>`coalesce(${isNewPurchase(viewedAt)}, false)`,
        isIssueOverdue: sql<boolean>`${isIssueOverdue(Date.now())}`,
        isRefundable: IS_REFUNDABLE,
        escrowExpiresOn: prepaidPurchase.escrowExpiresOn,
      })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .innerJoin(prepaidPlan, eq(prepaidPlan.id, order.prepaidPlanId))
      .innerJoin(catalogItem, eq(catalogItem.id, prepaidPlan.catalogItemId))
      .where(
        and(
          eq(order.userId, userId),
          isNotNull(order.paymentDate),
          // 綠界發行不出券、已改退刷整筆款項的購買沒有券
          isNull(prepaidPurchase.refundId),
        ),
      )
      .orderBy(desc(order.paymentDate), desc(prepaidPurchase.orderId));
    if (!purchases.length) return [];

    const tickets = await this.db
      .select({
        id: prepaidTicket.id,
        isReserved: sql<boolean>`${prepaidTicket.redemptionItemId} IS NOT NULL AND ${prepaidTicket.redeemedAt} IS NULL`,
        isRefunding: sql<boolean>`${prepaidTicket.refundId} IS NOT NULL AND ${prepaidTicket.status} = 'unused'`,
        orderId: prepaidTicket.orderId,
        setNumber: prepaidTicket.setNumber,
        status: prepaidTicket.status,
        ticketNo: prepaidTicket.ticketNo,
        type: prepaidTicket.type,
      })
      .from(prepaidTicket)
      .where(
        inArray(
          prepaidTicket.orderId,
          purchases.map(({ orderId }) => orderId),
        ),
      )
      .orderBy(
        asc(prepaidTicket.setNumber),
        asc(prepaidTicket.type),
        asc(prepaidTicket.id),
      );

    const stores = await findRedemptionStores(
      this.db,
      purchases.map((purchase) => purchase.catalogItem.id),
    );

    return purchases.map(({ orderDate, paymentDate, ...purchase }) => ({
      ...purchase,
      redemptionStores: stores.get(purchase.catalogItem.id) ?? [],
      purchasedAt: paymentDate ?? orderDate,
      tickets: tickets
        .filter(({ orderId }) => orderId === purchase.orderId)
        .map(
          ({
            id,
            isRefunding,
            isReserved,
            setNumber,
            status,
            ticketNo,
            type,
          }) => ({
            id,
            isRefunding,
            isReserved,
            setNumber,
            status,
            ticketNo,
            type,
          }),
        ),
    }));
  }
}
