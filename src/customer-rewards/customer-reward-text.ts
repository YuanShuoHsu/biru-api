import { BRAND_SCOPE_NAME } from '../common/constants/brand-scope.js';
import type { LiteralArgsI18n } from '../common/utils/i18n-literal-args.js';
import type { Language } from '../db/schema/enums.js';
import type { RewardBoard } from '../db/schema/leaderboards.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

export type CustomerRewardNotice = {
  couponCode: string | null;
  // null＝全品牌
  organizationName: string | null;
  points: number | null;
} & (
  | { board: RewardBoard; period: string; rank: number }
  | { referral: true }
  | { serial: number }
);

export const customerRewardLines = (
  i18n: LiteralArgsI18n<I18nTranslations>,
  rewards: CustomerRewardNotice[],
  lang: Language,
): string[] => {
  const number = new Intl.NumberFormat(lang);
  const month = new Intl.DateTimeFormat(lang, {
    month: 'long',
    timeZone: 'UTC',
    year: 'numeric',
  });

  return rewards.map((reward) => {
    const scope = reward.organizationName ?? BRAND_SCOPE_NAME[lang] ?? '';
    const prize =
      reward.points === null
        ? i18n.t('mail.customer_reward.prize.coupon', {
            args: { code: reward.couponCode ?? '' },
            lang,
          })
        : i18n.t('mail.customer_reward.prize.points', {
            args: { points: number.format(reward.points) },
            lang,
          });

    if ('referral' in reward)
      return i18n.t('mail.customer_reward.line.referral', {
        args: { prize },
        lang,
      });

    return 'serial' in reward
      ? i18n.t('mail.customer_reward.line.milestone', {
          args: { prize, scope, serial: number.format(reward.serial) },
          lang,
        })
      : i18n.t('mail.customer_reward.line.leaderboard', {
          args: {
            board: i18n.t(`mail.customer_reward.board.${reward.board}`, {
              lang,
            }),
            month: month.format(new Date(`${reward.period}-01T00:00:00Z`)),
            prize,
            rank: number.format(reward.rank),
            scope,
          },
          lang,
        });
  });
};

export const customerRewardPath = (rewards: CustomerRewardNotice[]) =>
  rewards.some(({ points }) => points === null)
    ? '/auth/coupons'
    : '/auth/points/transactions';
