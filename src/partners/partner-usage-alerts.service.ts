import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { findStoreMembers, notBanned } from '../common/utils/users.js';
import { coupon } from '../db/schema/coupons.js';
import { order } from '../db/schema/orders.js';
import { member } from '../db/schema/organizations.js';
import { partner, partnerCode, partnerOrder } from '../db/schema/partners.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';
import { isCountedOrder } from '../orders/counted-orders.js';

const BASELINE_DAYS = 28;
// 剛發出的碼還沒有平常的用量可比
const MIN_BASELINE_DAYS = 7;
const MIN_USES = 10;
const SPIKE_RATIO = 3;
// 連續幾天都暴增時不重複通知
const QUIET_DAYS = 7;

interface CodeUsage {
  average: number;
  code: string;
  couponId: string;
  partnerId: string;
  partnerName: string;
  uses: number;
}

const byCoupon = <TRow extends { couponId: string }>(rows: TRow[]) =>
  [...new Set(rows.map(({ couponId }) => couponId))].map((id) =>
    rows.filter(({ couponId }) => couponId === id),
  );

@Injectable()
export class PartnerUsageAlertsService {
  private readonly logger = new Logger(PartnerUsageAlertsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  async notifyUsageSpikes(now = new Date()): Promise<number> {
    const until = platformMidnight(now.getTime());
    const since = until - DAY_MS;
    const baselineStart = since - BASELINE_DAYS * DAY_MS;
    const uses = await this.db
      .select({
        code: coupon.code,
        codeCreatedAt: partnerCode.createdAt,
        couponId: coupon.id,
        orderedAt: order.createdAt,
        organizationId: order.sellerId,
        partnerId: partner.id,
        partnerName: partner.name,
      })
      .from(partnerOrder)
      .innerJoin(order, eq(order.id, partnerOrder.orderId))
      .innerJoin(coupon, eq(coupon.id, partnerOrder.couponId))
      .innerJoin(partnerCode, eq(partnerCode.couponId, coupon.id))
      .innerJoin(partner, eq(partner.id, partnerCode.partnerId))
      .where(
        and(
          isCountedOrder,
          gte(order.createdAt, new Date(baselineStart)),
          lt(order.createdAt, new Date(until)),
        ),
      );

    const usageOf = (rows: typeof uses): CodeUsage => {
      const { code, codeCreatedAt, couponId, partnerId, partnerName } = rows[0];
      const yesterday = rows.filter(
        ({ orderedAt }) => orderedAt.getTime() >= since,
      ).length;
      const days =
        (since -
          Math.max(baselineStart, platformMidnight(codeCreatedAt.getTime()))) /
        DAY_MS;

      return {
        average:
          days < MIN_BASELINE_DAYS
            ? Infinity
            : (rows.length - yesterday) / days,
        code,
        couponId,
        partnerId,
        partnerName,
        uses: yesterday,
      };
    };
    const spikes = byCoupon(uses)
      .map(usageOf)
      .filter(
        ({ average, uses }) =>
          uses >= MIN_USES && uses >= average * SPIKE_RATIO,
      );
    if (!spikes.length) return 0;

    const spikeIds = new Set(spikes.map(({ couponId }) => couponId));
    const storeIds = uses
      .filter(
        ({ couponId, orderedAt }) =>
          spikeIds.has(couponId) && orderedAt.getTime() >= since,
      )
      .map(({ organizationId }) => organizationId);
    const [admins, owners] = await Promise.all([
      this.db
        .select({ email: user.email, lang: user.lang })
        .from(user)
        .where(and(eq(user.role, 'admin'), notBanned(now))),
      findStoreMembers(this.db, storeIds, now, eq(member.role, 'owner')),
    ]);
    const adminEmails = new Set(admins.map(({ email }) => email));

    return this.db.transaction(async (tx) => {
      const claimed = await tx
        .update(partnerCode)
        .set({ usageAlertedAt: now })
        .where(
          and(
            inArray(partnerCode.couponId, [...spikeIds]),
            or(
              isNull(partnerCode.usageAlertedAt),
              lt(
                partnerCode.usageAlertedAt,
                new Date(now.getTime() - QUIET_DAYS * DAY_MS),
              ),
            ),
          ),
        )
        .returning({ couponId: partnerCode.couponId });
      const claimedIds = new Set(claimed.map(({ couponId }) => couponId));
      const alerts = spikes.filter(({ couponId }) => claimedIds.has(couponId));
      if (!alerts.length) return 0;

      const month = new Date(since + DAY_MS / 2).toISOString().slice(0, 7);

      const mails = [
        ...admins.map((recipient) => ({
          codes: alerts,
          organizationName: null,
          path:
            alerts.length === 1
              ? `/partners/list/${alerts[0].partnerId}`
              : '/partners/list',
          recipient,
        })),
        ...owners
          .filter(({ email }) => !adminEmails.has(email))
          .map(({ email, lang, organizationId, storeName, storeSlug }) => ({
            codes: byCoupon(
              uses.filter(
                (row) =>
                  row.organizationId === organizationId &&
                  claimedIds.has(row.couponId),
              ),
            )
              .map(usageOf)
              .filter(({ uses }) => uses > 0),
            organizationName: storeName,
            path: `/reports/partners?${new URLSearchParams({ month, organization: storeSlug })}`,
            recipient: { email, lang },
          }))
          .filter(({ codes }) => codes.length),
      ];

      let notified = 0;
      let failure: unknown;
      for (const mail of mails) {
        try {
          await this.mails.sendPartnerUsageAlert({
            ...mail,
            date: new Date(since),
          });
          notified += 1;
        } catch (error) {
          failure = error;
          this.logger.error(error);
        }
      }
      // 一封都沒寄出就復原，隔天還會再通知
      if (failure && !notified) throw failure;

      return notified;
    });
  }
}
