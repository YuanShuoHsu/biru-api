import { and, asc, eq, gte, isNull, or, sql } from 'drizzle-orm';

import { isWithinOpeningHours } from '../common/utils/opening-hours.js';
import { organization } from '../db/schema/organizations.js';
import { promotion, type Promotion } from '../db/schema/promotions.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

type PromotionTarget = { catalogItemId: string; sectionIds: string[] };

// null = 全部門市
export const promotionOrganizationIds = async (
  db: Pick<DrizzleDB, 'select'>,
  applicable: Promotion['applicableOrganizationIds'][],
): Promise<string[]> =>
  applicable.includes(null)
    ? (await db.select({ id: organization.id }).from(organization)).map(
        ({ id }) => id,
      )
    : [...new Set(applicable.flatMap((ids) => ids ?? []))];

// 含還沒開始、不在時段內和只限會員的，菜單用來預告
export const loadListedPromotions = (
  db: Pick<DrizzleDB, 'query'>,
  organizationId: string,
  at: Date,
): Promise<Promotion[]> =>
  db.query.promotion.findMany({
    orderBy: [asc(promotion.createdAt), asc(promotion.id)],
    where: and(
      eq(promotion.isActive, true),
      or(
        isNull(promotion.applicableOrganizationIds),
        sql`${organizationId} = ANY(${promotion.applicableOrganizationIds})`,
      ),
      or(isNull(promotion.validThrough), gte(promotion.validThrough, at)),
      or(
        eq(promotion.discountType, 'percentage'),
        // RQB 會改寫 sql fragment 內的 Column，跨表欄位須寫死別名
        sql`${promotion.discountCurrency} = (SELECT "org"."currency" FROM ${organization} AS "org" WHERE "org"."id" = ${organizationId})`,
      ),
    ),
  });

export const loadActivePromotions = async (
  db: Pick<DrizzleDB, 'query'>,
  organizationId: string,
  { at, isMember }: { at: Date; isMember: boolean },
): Promise<Promotion[]> =>
  (await loadListedPromotions(db, organizationId, at)).filter(
    ({ availableHours, isMemberOnly, validFrom }) =>
      (isMember || !isMemberOnly) &&
      (!validFrom || validFrom <= at) &&
      isWithinOpeningHours(availableHours, at),
  );

const isTargeted = (
  { catalogItemIds, catalogSectionIds }: Promotion,
  { catalogItemId, sectionIds }: PromotionTarget,
): boolean =>
  catalogItemIds.includes(catalogItemId) ||
  catalogSectionIds.some((id) => sectionIds.includes(id));

export const promotedPrice = (
  {
    discountType,
    discountValue,
  }: Pick<Promotion, 'discountType' | 'discountValue'>,
  listPrice: number,
): number =>
  Math.max(
    0,
    listPrice -
      (discountType === 'percentage'
        ? Math.round((listPrice * Number(discountValue)) / 100)
        : Number(discountValue)),
  );

export const promotionsFor = (
  promotions: Promotion[],
  target: PromotionTarget,
  listPrice: number,
): { price: number; promotion: Promotion }[] =>
  promotions.flatMap((candidate) => {
    const price = promotedPrice(candidate, listPrice);

    return isTargeted(candidate, target) && price < listPrice
      ? [{ price, promotion: candidate }]
      : [];
  });

export const bestPromotionFor = (
  promotions: Promotion[],
  target: PromotionTarget,
  { listPrice, price }: { listPrice: number; price: number },
): { price: number; promotion: Promotion } | null =>
  promotionsFor(promotions, target, listPrice).reduce<{
    price: number;
    promotion: Promotion;
  } | null>(
    (best, candidate) =>
      candidate.price < (best?.price ?? price) ? candidate : best,
    null,
  );
