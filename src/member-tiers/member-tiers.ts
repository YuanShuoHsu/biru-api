import { memberTierEnum, type MemberTier } from '../db/schema/member-tiers.js';

export const MEMBER_TIERS = memberTierEnum.enumValues;

export const MEMBER_TIER_THRESHOLDS = {
  starter: 0,
  bronze: 40,
  silver: 100,
  gold: 200,
} as const satisfies Record<MemberTier, number>;

export const tierRank = (tier: MemberTier): number =>
  MEMBER_TIERS.indexOf(tier);

export const tierForPoints = (points: number): MemberTier =>
  MEMBER_TIERS.findLast((tier) => points >= MEMBER_TIER_THRESHOLDS[tier]) ??
  'starter';
