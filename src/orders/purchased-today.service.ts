import { Inject, Injectable } from '@nestjs/common';

import { and, eq, isNotNull } from 'drizzle-orm';
import { getOrganizationIdBySlug } from '../common/utils/organizations.js';
import { menu, menuItem, modifier, offer } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import type {
  ModifierPurchasedTodayDto,
  PurchasedTodayDto,
} from './dto/purchased-today.dto.js';
import {
  modifiersPurchasedToday,
  purchasedToday,
} from './eligible-quantity.js';

@Injectable()
export class PurchasedTodayService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findForUser(
    userId: string,
    organizationSlug: string,
  ): Promise<PurchasedTodayDto[]> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );
    const limited = await this.db
      .selectDistinct({ menuItemId: menuItem.id })
      .from(offer)
      .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .where(
        and(
          eq(menu.organizationId, organizationId),
          isNotNull(offer.eligibleQuantity),
        ),
      );
    const purchased = await purchasedToday(
      this.db,
      organizationId,
      userId,
      limited.map(({ menuItemId }) => menuItemId),
    );

    return [...purchased].map(([menuItemId, quantity]) => ({
      menuItemId,
      quantity,
    }));
  }

  async findModifiersForUser(
    userId: string,
    organizationSlug: string,
  ): Promise<ModifierPurchasedTodayDto[]> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );
    // 訂單快照記的是目錄選項 id，限購設定在本店覆寫列上
    const limited = await this.db
      .select({ catalogModifierId: modifier.catalogModifierId })
      .from(modifier)
      .innerJoin(menu, eq(menu.id, modifier.menuId))
      .where(
        and(
          eq(menu.organizationId, organizationId),
          isNotNull(modifier.catalogModifierId),
          isNotNull(modifier.eligibleQuantity),
        ),
      );
    const purchased = await modifiersPurchasedToday(
      this.db,
      organizationId,
      userId,
      limited.flatMap(({ catalogModifierId }) => catalogModifierId ?? []),
    );

    return [...purchased].map(([modifierId, quantity]) => ({
      modifierId,
      quantity,
    }));
  }
}
