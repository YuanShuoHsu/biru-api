import { DAY_MS } from '../common/constants/timezone.js';
import type { Coupon, UserCoupon } from '../db/schema/coupons.js';

const EXPIRING_SOON_DAYS = 7;

type WalletCoupon = {
  coupon: Pick<Coupon, 'isActive' | 'validThrough'>;
  voucher: Pick<UserCoupon, 'createdAt' | 'expiresAt' | 'usedAt'>;
};

export const walletCouponEndsAt = ({ coupon, voucher }: WalletCoupon): number =>
  Math.min(
    coupon.validThrough?.getTime() ?? Infinity,
    voucher.expiresAt?.getTime() ?? Infinity,
  );

export const walletCouponReminder = (
  walletCoupon: WalletCoupon,
  viewedAt: Date | null,
  now = new Date(),
) => {
  const { coupon, voucher } = walletCoupon;
  const endsAt = walletCouponEndsAt(walletCoupon);
  const remindsAt = endsAt - EXPIRING_SOON_DAYS * DAY_MS;
  const isUsable = !voucher.usedAt && coupon.isActive && now.getTime() < endsAt;
  const viewedTime = viewedAt?.getTime() ?? -Infinity;

  const isNew = isUsable && voucher.createdAt.getTime() > viewedTime;
  const isExpiringSoon = isUsable && now.getTime() >= remindsAt;

  return {
    isExpiringSoon,
    isNew,
    isUnseen: isNew || (isExpiringSoon && remindsAt > viewedTime),
  };
};
