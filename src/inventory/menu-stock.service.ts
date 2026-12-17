import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import {
  menu,
  menuItem,
  modifier,
  modifierGroup,
  offer,
  type ItemAvailability,
} from '../db/schema/menus.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MENU_UPDATED_EVENT } from '../events/menu-updated.event.js';

import {
  hasDueDailyLimits,
  loadBusinessDay,
  resetDailyLimits,
} from './offer-daily-limit.js';

// 庫存只存到小數第三位，每份用量四捨五入後會差半個最小單位
export const QUANTITY_TOLERANCE = 0.0005;

// 店員送出與目前相同的供應狀態（例如只改價格）時保留自動售完，補貨後仍會自動恢復
export const keepAutoSoldOut = (
  availability: ItemAvailability | null | undefined,
  table: typeof offer | typeof modifier,
) =>
  availability === undefined
    ? {}
    : {
        autoSoldOut: sql<boolean>`${table.autoSoldOut} and ${table.availability} is not distinct from ${availability}::item_availability`,
      };

const isShort = ({
  inventoryLevel,
}: {
  inventoryLevel: { value?: number } | null;
}) => typeof inventoryLevel?.value === 'number' && inventoryLevel.value < 1;

const soldOutChanges = (
  rows: {
    autoSoldOut: boolean;
    availability: ItemAvailability | null;
    id: string;
    inventoryLevel: { value?: number } | null;
  }[],
) => ({
  toInStock: rows
    .filter(
      (row) =>
        row.availability === 'SoldOut' && row.autoSoldOut && !isShort(row),
    )
    .map(({ id }) => id),
  toSoldOut: rows
    .filter(
      (row) => (row.availability ?? 'InStock') === 'InStock' && isShort(row),
    )
    .map(({ id }) => id),
});

@Injectable()
export class MenuStockService {
  private readonly logger = new Logger(MenuStockService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async refresh(organizationId: string, menuChanged = false): Promise<void> {
    let changed = menuChanged;
    try {
      changed = (await this.sync(organizationId)) || changed;
    } catch (error) {
      this.logger.error(
        `Failed to sync sold-out states of organization ${organizationId}`,
        error,
      );
    }

    if (changed) this.eventEmitter.emit(MENU_UPDATED_EVENT, { organizationId });
  }

  async resetDailyLimits(organizationId?: string): Promise<number> {
    if (organizationId)
      return (await this.resetOrganizationDailyLimits(organizationId)) ? 1 : 0;

    const organizations = await union(
      this.db
        .selectDistinct({ id: menu.organizationId })
        .from(offer)
        .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
        .innerJoin(menu, eq(menu.id, menuItem.menuId))
        .where(isNotNull(offer.dailyLimit)),
      this.db
        .selectDistinct({ id: menu.organizationId })
        .from(modifier)
        .innerJoin(
          modifierGroup,
          eq(modifierGroup.id, modifier.modifierGroupId),
        )
        .innerJoin(menu, eq(menu.id, modifierGroup.menuId))
        .where(isNotNull(modifier.dailyLimit)),
    ).orderBy(asc(menu.organizationId));

    let reset = 0;
    for (const { id } of organizations)
      try {
        if (await this.resetOrganizationDailyLimits(id)) reset++;
      } catch (error) {
        this.logger.error(
          `Failed to reset daily limits of organization ${id}`,
          error,
        );
      }

    return reset;
  }

  private async resetOrganizationDailyLimits(
    organizationId: string,
  ): Promise<boolean> {
    const now = Date.now();
    const latestPossibleToday = platformDateString(new Date(now + DAY_MS));
    if (
      !(await hasDueDailyLimits(this.db, organizationId, latestPossibleToday))
    )
      return false;

    const today = (await loadBusinessDay(this.db, organizationId, now)).of(now);
    if (!(await hasDueDailyLimits(this.db, organizationId, today)))
      return false;

    const reset = await this.db.transaction((tx) =>
      resetDailyLimits(tx, organizationId, today),
    );
    if (reset) await this.refresh(organizationId, true);

    return reset;
  }

  async sync(organizationId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const offers = await tx
        .select({
          autoSoldOut: offer.autoSoldOut,
          availability: offer.availability,
          id: offer.id,
          inventoryLevel: offer.inventoryLevel,
        })
        .from(offer)
        .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
        .innerJoin(menu, eq(menu.id, menuItem.menuId))
        .where(eq(menu.organizationId, organizationId))
        .orderBy(asc(offer.id))
        .for('update', { of: offer });
      const modifiers = await tx
        .select({
          autoSoldOut: modifier.autoSoldOut,
          availability: modifier.availability,
          id: modifier.id,
          inventoryLevel: modifier.inventoryLevel,
        })
        .from(modifier)
        .innerJoin(
          modifierGroup,
          eq(modifierGroup.id, modifier.modifierGroupId),
        )
        .innerJoin(menu, eq(menu.id, modifierGroup.menuId))
        .where(
          and(
            eq(menu.organizationId, organizationId),
            or(
              eq(modifier.autoSoldOut, true),
              isNotNull(modifier.inventoryLevel),
            ),
          ),
        )
        .orderBy(asc(modifier.id))
        .for('update', { of: modifier });
      if (!offers.length && !modifiers.length) return false;

      const offerChanges = soldOutChanges(offers);
      const modifierChanges = soldOutChanges(modifiers);

      const updatedAt = new Date();
      for (const [table, { toInStock, toSoldOut }] of [
        [offer, offerChanges],
        [modifier, modifierChanges],
      ] as const) {
        if (toSoldOut.length)
          await tx
            .update(table)
            .set({ autoSoldOut: true, availability: 'SoldOut', updatedAt })
            .where(inArray(table.id, toSoldOut));
        if (toInStock.length)
          await tx
            .update(table)
            .set({ autoSoldOut: false, availability: 'InStock', updatedAt })
            .where(inArray(table.id, toInStock));
      }

      return [offerChanges, modifierChanges].some(
        ({ toInStock, toSoldOut }) =>
          toInStock.length > 0 || toSoldOut.length > 0,
      );
    });
  }
}
