import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

import { and, eq, gt, isNull } from 'drizzle-orm';
import QRCode from 'qrcode';

import { CouponsService } from '../coupons/coupons.service.js';
import {
  tabletMemberApproval,
  tabletMemberGrant,
} from '../db/schema/member-barcodes.js';
import { organization } from '../db/schema/organizations.js';
import { tabletDevice } from '../db/schema/tablets.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { maskName } from '../leaderboards/leaderboard-identity.js';
import { OrderPricingService } from '../orders/order-pricing.service.js';
import { orderTotalsOf } from '../orders/order-totals.js';
import { PointsService } from '../points/points.service.js';
import type { MemberGrantCart } from '../tablets/member-grant-cart.js';
import { hashSecret, randomSecret } from '../tablets/tablet-credentials.js';
import { notFoundError } from '../tablets/tablet-errors.js';
import { issueTabletMemberGrant } from '../tablets/tablet-member-grant.js';

import type {
  ApproveTabletApprovalDto,
  TabletApprovalResponseDto,
  TabletMemberApprovalResponseDto,
  TabletMemberApprovalStatusResponseDto,
} from './dto/tablet-member-approval.dto.js';

const APPROVAL_TTL_MS = 5 * 60 * 1000;

const waitingApproval = (token: string) =>
  and(
    eq(tabletMemberApproval.tokenHash, hashSecret(token)),
    isNull(tabletMemberApproval.memberGrantId),
    gt(tabletMemberApproval.expiresAt, new Date()),
  );

@Injectable()
export class TabletMemberApprovalsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly configService: ConfigService,
    private readonly couponsService: CouponsService,
    private readonly orderPricingService: OrderPricingService,
    private readonly pointsService: PointsService,
  ) {}

  async create(
    tabletId: string,
    { items, mode }: MemberGrantCart,
  ): Promise<TabletMemberApprovalResponseDto> {
    const id = randomUUID();
    const token = randomSecret();
    const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);
    await this.db.insert(tabletMemberApproval).values({
      id,
      tabletDeviceId: tabletId,
      tokenHash: hashSecret(token),
      cart: { items, mode },
      expiresAt,
    });

    const url = new URL(
      '/auth/tablet-approval',
      this.configService.getOrThrow<string>('NEXT_URL'),
    );
    url.searchParams.set('token', token);

    return {
      id,
      qrSvg: await QRCode.toString(url.href, { type: 'svg' }),
      expiresAt,
    };
  }

  async status(
    tabletId: string,
    id: string,
  ): Promise<TabletMemberApprovalStatusResponseDto> {
    const [found] = await this.db
      .select({
        couponCode: tabletMemberApproval.couponCode,
        approvalExpiresAt: tabletMemberApproval.expiresAt,
        grantId: tabletMemberGrant.id,
        grantExpiresAt: tabletMemberGrant.expiresAt,
        memberName: user.name,
      })
      .from(tabletMemberApproval)
      .leftJoin(
        tabletMemberGrant,
        eq(tabletMemberGrant.id, tabletMemberApproval.memberGrantId),
      )
      .leftJoin(user, eq(user.id, tabletMemberGrant.userId))
      .where(
        and(
          eq(tabletMemberApproval.id, id),
          eq(tabletMemberApproval.tabletDeviceId, tabletId),
        ),
      );
    if (!found) throw notFoundError('tabletMemberApprovalNotFound');

    const { approvalExpiresAt, couponCode, grantExpiresAt, grantId } = found;
    if (!grantId || !grantExpiresAt) {
      if (approvalExpiresAt <= new Date())
        throw notFoundError('tabletMemberApprovalNotFound');
      return { memberGrant: null, couponCode: null };
    }

    return {
      memberGrant: {
        id: grantId,
        memberName: maskName(found.memberName ?? ''),
        expiresAt: grantExpiresAt,
      },
      couponCode,
    };
  }

  private async findWaiting(token: string) {
    const [found] = await this.db
      .select({
        cart: tabletMemberApproval.cart,
        currency: organization.currency,
        expiresAt: tabletMemberApproval.expiresAt,
        organizationId: organization.id,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        tabletName: tabletDevice.name,
      })
      .from(tabletMemberApproval)
      .innerJoin(
        tabletDevice,
        eq(tabletDevice.id, tabletMemberApproval.tabletDeviceId),
      )
      .innerJoin(organization, eq(organization.id, tabletDevice.organizationId))
      .where(and(waitingApproval(token), isNull(tabletDevice.revokedAt)));
    if (!found) throw notFoundError('tabletMemberApprovalNotFound');
    return found;
  }

  async find(
    userId: string,
    token: string,
  ): Promise<TabletApprovalResponseDto> {
    const { cart, organizationId, ...approval } = await this.findWaiting(token);
    const [items, { balance, redeemableCoupons }] = await Promise.all([
      this.orderPricingService.resolveOrderItems(
        organizationId,
        cart.items,
        cart.mode,
        new Date(),
        userId,
      ),
      this.pointsService.findRedeemableAt(organizationId, userId),
    ]);

    return {
      ...approval,
      ...cart,
      lines: items.map(({ menuItemName, orderQuantity, unitPrice }) => ({
        name: menuItemName,
        quantity: orderQuantity,
        amount: (Number(unitPrice) * orderQuantity).toFixed(2),
      })),
      total: orderTotalsOf(items).total.toFixed(2),
      pointsBalance: balance,
      redeemableCoupons,
    };
  }

  async approve(
    userId: string,
    token: string,
    { couponCode }: ApproveTabletApprovalDto,
  ): Promise<void> {
    const { cart, organizationSlug } = await this.findWaiting(token);
    if (couponCode)
      await this.couponsService.validate(
        organizationSlug,
        { ...cart, code: couponCode },
        userId,
      );

    await this.db.transaction(async (tx) => {
      const [waiting] = await tx
        .select({
          id: tabletMemberApproval.id,
          tabletDeviceId: tabletMemberApproval.tabletDeviceId,
        })
        .from(tabletMemberApproval)
        .where(waitingApproval(token))
        .for('update');
      if (!waiting) throw notFoundError('tabletMemberApprovalNotFound');

      const grant = await issueTabletMemberGrant(
        tx,
        waiting.tabletDeviceId,
        userId,
        cart,
      );
      await tx
        .update(tabletMemberApproval)
        .set({ couponCode: couponCode ?? null, memberGrantId: grant.id })
        .where(eq(tabletMemberApproval.id, waiting.id));
    });
  }
}
