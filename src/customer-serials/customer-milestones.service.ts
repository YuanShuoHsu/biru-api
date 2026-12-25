import { Inject, Injectable } from '@nestjs/common';

import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { auditLog } from '../db/schema/audit.js';
import { coupon } from '../db/schema/coupons.js';
import { customerRewardGrant } from '../db/schema/customer-rewards.js';
import { customerMilestone } from '../db/schema/customer-serials.js';
import { order, type OrderStatus } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { inMilestoneScope } from './customer-serials.js';
import type {
  CustomerMilestoneOrderChangeDto,
  CustomerMilestoneRecordDto,
} from './dto/customer-milestone.dto.js';

@Injectable()
export class CustomerMilestonesService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  // 門市看得到在自己店裡達到的全品牌里程碑
  async listRecords(
    sellerId: string | null,
  ): Promise<CustomerMilestoneRecordDto[]> {
    const records = await this.db
      .select({
        id: customerMilestone.id,
        organizationId: customerMilestone.organizationId,
        serial: customerMilestone.serial,
        reachedAt: customerMilestone.reachedAt,
        revokedAt: customerMilestone.revokedAt,
        userName: user.name,
        userEmail: user.email,
        orderId: customerMilestone.orderId,
        orderNumber: order.orderNumber,
        confirmationNumber: order.confirmationNumber,
        organizationName: organization.name,
        reward: {
          points: customerRewardGrant.points,
          couponCode: coupon.code,
          issuedAt: customerRewardGrant.issuedAt,
          revokedAt: customerRewardGrant.revokedAt,
        },
        rewardGrantId: customerRewardGrant.id,
      })
      .from(customerMilestone)
      .innerJoin(order, eq(order.id, customerMilestone.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .leftJoin(user, eq(user.id, customerMilestone.userId))
      .leftJoin(
        customerRewardGrant,
        eq(customerRewardGrant.milestoneId, customerMilestone.id),
      )
      .leftJoin(coupon, eq(coupon.id, customerRewardGrant.couponId))
      .where(
        sellerId === null
          ? undefined
          : or(
              inMilestoneScope(sellerId),
              and(inMilestoneScope(null), eq(order.sellerId, sellerId)),
            ),
      )
      .orderBy(desc(customerMilestone.reachedAt), asc(customerMilestone.id));
    const changes = await this.orderChanges(
      records.map(({ orderId }) => orderId),
    );

    return records.map(
      ({ organizationId, reward, rewardGrantId, ...record }) => ({
        ...record,
        reward: rewardGrantId ? reward : null,
        scope: organizationId === null ? 'brand' : 'store',
        orderChanges: changes.get(record.orderId) ?? [],
      }),
    );
  }

  private async orderChanges(orderIds: string[]) {
    const rows = orderIds.length
      ? await this.db
          .select({
            orderId: auditLog.resourceId,
            before: sql<OrderStatus | null>`${auditLog.changes} #>> '{orderStatus,before}'`,
            after: sql<OrderStatus>`${auditLog.changes} #>> '{orderStatus,after}'`,
            actorName: auditLog.actorName,
            actorEmail: auditLog.actorEmail,
            createdAt: auditLog.createdAt,
          })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.resource, 'order'),
              inArray(auditLog.resourceId, orderIds),
              sql`${auditLog.changes} ? 'orderStatus'`,
            ),
          )
          .orderBy(asc(auditLog.createdAt), asc(auditLog.id))
      : [];

    const changes = new Map<string, CustomerMilestoneOrderChangeDto[]>();
    for (const { orderId, ...change } of rows)
      changes.set(orderId, [...(changes.get(orderId) ?? []), change]);
    return changes;
  }
}
