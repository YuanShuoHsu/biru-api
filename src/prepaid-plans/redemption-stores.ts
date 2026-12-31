import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm';

import { listingStillSold } from '../catalog/listing-still-sold.js';
import { isComingSoon } from '../common/utils/organization-opening.js';
import { menu, menuItem } from '../db/schema/menus.js';
import {
  organization,
  organizationOperatingType,
} from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PrepaidRedemptionStoreDto } from './dto/prepaid-plan-response.dto.js';
import { TICKET_CURRENCY } from './prepaid-redemptions.js';

export const findRedemptionStores = async (
  db: Pick<DrizzleDB, 'selectDistinct'>,
  catalogItemIds: string[],
): Promise<Map<string, PrepaidRedemptionStoreDto[]>> => {
  const found = catalogItemIds.length
    ? await db
        .selectDistinct({
          catalogItemId: menuItem.catalogItemId,
          comingSoon: organization.comingSoon,
          id: organization.id,
          name: organization.name,
          openingDate: organization.openingDate,
          slug: organization.slug,
        })
        .from(menuItem)
        .innerJoin(menu, eq(menu.id, menuItem.menuId))
        .innerJoin(organization, eq(organization.id, menu.organizationId))
        .leftJoin(
          organizationOperatingType,
          eq(organizationOperatingType.organizationId, organization.id),
        )
        .where(
          and(
            inArray(menuItem.catalogItemId, [...new Set(catalogItemIds)]),
            listingStillSold,
            eq(organization.currency, TICKET_CURRENCY),
            isNull(organization.closedAt),
            or(
              isNull(organizationOperatingType.operatingType),
              ne(organizationOperatingType.operatingType, 'franchise'),
            ),
          ),
        )
        .orderBy(asc(organization.name), asc(organization.id))
    : [];

  const now = new Date();
  const stores = new Map<string, PrepaidRedemptionStoreDto[]>();
  for (const { catalogItemId, id, name, slug, ...opening } of found) {
    if (!catalogItemId || isComingSoon(opening, now)) continue;
    stores.set(catalogItemId, [
      ...(stores.get(catalogItemId) ?? []),
      { id, name, slug },
    ]);
  }

  return stores;
};
