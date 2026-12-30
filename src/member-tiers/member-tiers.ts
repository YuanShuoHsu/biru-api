import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { memberTierEnum, type MemberTier } from '../db/schema/member-tiers.js';

export const MEMBER_TIERS = memberTierEnum.enumValues;

export const MEMBER_TIER_THRESHOLDS = {
  starter: 0,
  bronze: 40,
  silver: 100,
  gold: 200,
} as const satisfies Record<MemberTier, number>;

// 保級只要賺到這一級與前一級門檻的差
export const MEMBER_TIER_RETENTION_POINTS = {
  starter: 0,
  bronze: 40,
  silver: 60,
  gold: 100,
} as const satisfies Record<MemberTier, number>;

export const MEMBER_TIER_GIFTS = ['discount', 'freeDrink'] as const;
export type MemberTierGift = (typeof MEMBER_TIER_GIFTS)[number];

// 每一級第一次升上去送免費飲品券；之後到期續期，或降級後升回時改送這裡的
export const MEMBER_TIER_RENEWAL_GIFTS = {
  starter: null,
  bronze: null,
  silver: 'discount',
  gold: 'freeDrink',
} as const satisfies Record<MemberTier, MemberTierGift | null>;
export const MEMBER_TIER_RENEWAL_DISCOUNT = 50;
export const MEMBER_TIER_GIFT_VALID_DAYS = 90;

const RETENTION_REMINDER_DAYS = 30;

// 到期日在這個時間之前的會員，提醒他快要到期；信件和登入後的提示用同一個範圍
export const retentionReminderCutoff = (now: Date): Date =>
  new Date(
    platformMidnight(now.getTime()) + (RETENTION_REMINDER_DAYS + 1) * DAY_MS,
  );

export const tierRank = (tier: MemberTier): number =>
  MEMBER_TIERS.indexOf(tier);

export const tierForPoints = (points: number): MemberTier =>
  MEMBER_TIERS.findLast((tier) => points >= MEMBER_TIER_THRESHOLDS[tier]) ??
  'starter';
