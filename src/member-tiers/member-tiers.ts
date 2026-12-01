import { memberTierEnum, type MemberTier } from '../db/schema/member-tiers.js';

export const MEMBER_TIERS = memberTierEnum.enumValues;

export const MEMBER_TIER_THRESHOLDS = {
  kitten: 0,
  meowian: 60,
  master: 150,
} as const satisfies Record<MemberTier, number>;

export const tierRank = (tier: MemberTier): number =>
  MEMBER_TIERS.indexOf(tier);

export const tierForPoints = (points: number): MemberTier =>
  MEMBER_TIERS.findLast((tier) => points >= MEMBER_TIER_THRESHOLDS[tier]) ??
  'kitten';
