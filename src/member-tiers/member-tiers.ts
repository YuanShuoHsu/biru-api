import { memberTierEnum, type MemberTier } from '../db/schema/member-tiers.js';

export const MEMBER_TIERS = memberTierEnum.enumValues;

export const MEMBER_TIER_THRESHOLDS = {
  starter: 0,
  bronze: 40,
  silver: 100,
  gold: 200,
} as const satisfies Record<MemberTier, number>;

// 升到 starter 以外的每一級各送一張免費飲品券
export const MEMBER_TIER_GIFT_VALID_DAYS = 90;

export const tierRank = (tier: MemberTier): number =>
  MEMBER_TIERS.indexOf(tier);

export const tierForPoints = (points: number): MemberTier =>
  MEMBER_TIERS.findLast((tier) => points >= MEMBER_TIER_THRESHOLDS[tier]) ??
  'starter';
