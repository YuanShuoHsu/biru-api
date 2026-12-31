import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm';

import { listingStillSold } from '../catalog/listing-still-sold.js';
import { assertOrganizationServing } from '../common/utils/organization-closure.js';
import { isComingSoon } from '../common/utils/organization-opening.js';
import { organizationNotFoundError } from '../common/utils/organizations.js';
import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import { catalogItem } from '../db/schema/catalog.js';
import type { Language } from '../db/schema/enums.js';
import { menu, menuItem } from '../db/schema/menus.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import {
  prepaidPlan,
  prepaidPurchase,
  prepaidTicket,
} from '../db/schema/prepaid-plans.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';
import { findPaymentResolution } from '../ecpay/utils/find-payment-resolution.js';
import type { CreatePrepaidPurchaseDto } from '../orders/dto/create-prepaid-purchase.dto.js';
import type { CreateOrderResponseDto } from '../orders/dto/order-response.dto.js';
import { orderAccessToken } from '../orders/order-access-token.js';
import { OrdersService } from '../orders/orders.service.js';

import type {
  CreatePrepaidPlanDto,
  UpdatePrepaidPlanDto,
} from './dto/create-prepaid-plan.dto.js';
import type {
  MyPrepaidPurchaseResponseDto,
  PrepaidPlanListResponseDto,
  PrepaidPlanResponseDto,
} from './dto/prepaid-plan-response.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './prepaid-plan-errors.js';
import {
  maxPrepaidSetQuantity,
  TICKET_CURRENCY,
} from './prepaid-redemptions.js';
import { isIssueOverdue } from './prepaid-ticket-issue.service.js';

@Injectable()
export class PrepaidPlansService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayTicketService: EcpayTicketService,
    private readonly ordersService: OrdersService,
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

    return plans.map((plan) => ({
      ...plan,
      currency: TICKET_CURRENCY,
      maxSetQuantity: maxPrepaidSetQuantity(plan.paidQuantity),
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

  private async findOrganization(slug: string) {
    const found = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
      columns: {
        closedAt: true,
        comingSoon: true,
        currency: true,
        id: true,
        openingDate: true,
      },
    });
    if (!found) throw organizationNotFoundError();

    return found;
  }

  private async findPurchasable(
    { currency, id }: { currency: string; id: string },
    planId?: string,
  ): Promise<PrepaidPlanResponseDto[]> {
    if (!this.ecpayTicketService.isAvailable || currency !== TICKET_CURRENCY)
      return [];

    // 電子票券以品牌特店發行，只能用品牌特店收到的款項
    const { source } = await findPaymentResolution(this.db, id);
    if (source !== 'brand') return [];

    return this.find(
      and(
        planId ? eq(prepaidPlan.id, planId) : undefined,
        eq(prepaidPlan.isActive, true),
        eq(catalogItem.discontinued, false),
        exists(
          this.db
            .select({ id: menuItem.id })
            .from(menuItem)
            .innerJoin(menu, eq(menu.id, menuItem.menuId))
            .where(
              and(
                eq(menu.organizationId, id),
                eq(menuItem.catalogItemId, prepaidPlan.catalogItemId),
                listingStillSold,
              ),
            ),
        ),
      ),
    );
  }

  async findForOrganization(slug: string): Promise<PrepaidPlanListResponseDto> {
    const found = await this.findOrganization(slug);
    const data =
      found.closedAt || isComingSoon(found, new Date())
        ? []
        : await this.findPurchasable(found);

    return { data, total: data.length };
  }

  async purchase(
    slug: string,
    planId: string,
    dto: CreatePrepaidPurchaseDto,
    userId: string,
    locale: Language,
    idempotencyKey: string | null,
  ): Promise<CreateOrderResponseDto> {
    const found = await this.findOrganization(slug);
    assertOrganizationServing(found);

    const [plan] = await this.findPurchasable(found, planId);
    if (!plan) throw badRequestError('unavailable');

    const created = await this.ordersService.createPrepaidPurchase(
      found.id,
      plan,
      dto,
      userId,
      locale,
      idempotencyKey,
    );

    return { ...created, accessToken: orderAccessToken(created.id) };
  }

  async findMine(userId: string): Promise<MyPrepaidPurchaseResponseDto[]> {
    const purchases = await this.db
      .select({
        orderId: prepaidPurchase.orderId,
        planName: prepaidPlan.name,
        catalogItem: { id: catalogItem.id, name: catalogItem.name },
        paymentDate: order.paymentDate,
        orderDate: order.orderDate,
        confirmationNumber: order.confirmationNumber,
        organizationName: organization.name,
        issuedAt: prepaidPurchase.issuedAt,
        isIssueOverdue: sql<boolean>`${isIssueOverdue(Date.now())}`,
        escrowExpiresOn: prepaidPurchase.escrowExpiresOn,
      })
      .from(prepaidPurchase)
      .innerJoin(order, eq(order.id, prepaidPurchase.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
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

    return purchases.map(({ orderDate, paymentDate, ...purchase }) => ({
      ...purchase,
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
