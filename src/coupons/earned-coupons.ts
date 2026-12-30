import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';

// 等級禮與用點數兌換的券，拿到後幾天內有效
export const EARNED_COUPON_VALID_DAYS = 90;

export const earnedCouponExpiresAt = (issuedAt: Date): Date =>
  new Date(
    platformMidnight(issuedAt.getTime()) +
      (EARNED_COUPON_VALID_DAYS + 1) * DAY_MS,
  );
