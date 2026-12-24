import { inArray } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import type { Coupon } from '../db/schema/coupons.js';
import type { Language } from '../db/schema/enums.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { toLanguage } from '../common/utils/language.js';

import { localize } from '../menus/menus-public.service.js';

import type { CustomerCouponDto } from './dto/coupon-response.dto.js';

type NameMap = Map<string, string | null>;

export const findCouponTargetNames = async (
  db: Pick<DrizzleDB, 'select'>,
  coupons: Pick<
    Coupon,
    'menuItemIds' | 'menuSectionIds' | 'requiredMenuSectionIds'
  >[],
  lang: Language,
): Promise<{ items: NameMap; sections: NameMap }> => {
  const itemIds = [...new Set(coupons.flatMap((c) => c.menuItemIds ?? []))];
  const sectionIds = [
    ...new Set(
      coupons.flatMap((c) => [
        ...(c.menuSectionIds ?? []),
        ...(c.requiredMenuSectionIds ?? []),
      ]),
    ),
  ];
  const [items, sections] = await Promise.all([
    itemIds.length
      ? db
          .select({ id: catalogItem.id, name: catalogItem.name })
          .from(catalogItem)
          .where(inArray(catalogItem.id, itemIds))
      : [],
    sectionIds.length
      ? db
          .select({ id: catalogSection.id, name: catalogSection.name })
          .from(catalogSection)
          .where(inArray(catalogSection.id, sectionIds))
      : [],
  ]);

  return {
    items: new Map(items.map(({ id, name }) => [id, localize(name, lang)])),
    sections: new Map(
      sections.map(({ id, name }) => [id, localize(name, lang)]),
    ),
  };
};

const namesOf = (names: NameMap, ids: string[] | null) =>
  ids?.length ? ids.flatMap((id) => names.get(id) || []) : null;

export const customerCouponMapper = async (
  db: Pick<DrizzleDB, 'select'>,
  coupons: Coupon[],
): Promise<(found: Coupon) => CustomerCouponDto> => {
  const { items, sections } = await findCouponTargetNames(
    db,
    coupons.filter(({ scope }) => scope === 'item'),
    toLanguage(I18nContext.current()?.lang),
  );

  return (found) => ({
    id: found.id,
    code: found.code,
    discountCurrency: found.discountCurrency,
    discountType: found.discountType,
    discountValue: found.discountValue,
    freeDrink: found.freeDrink,
    minSubtotal: found.minSubtotal,
    newCustomerOnly: found.newCustomerOnly,
    scope: found.scope,
    ...(found.scope === 'item' && {
      maxDiscountedQuantity: found.maxDiscountedQuantity,
      menuItemNames: namesOf(items, found.menuItemIds),
      menuSectionNames: namesOf(sections, found.menuSectionIds),
      requiredMenuSectionNames: namesOf(sections, found.requiredMenuSectionIds),
    }),
    validFrom: found.validFrom,
    validThrough: found.validThrough,
    isActive: found.isActive,
  });
};
