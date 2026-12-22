import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, desc, eq, gte, inArray, lt } from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import {
  ingredient,
  ingredientPriceHistory,
  supplier,
} from '../db/schema/inventory.js';
import { member, organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';
import { localize } from '../menus/menus-public.service.js';

import {
  type ExpiringIngredient,
  findExpiringIngredients,
} from './expiring-lots.js';
import {
  unitPriceChangeRate,
  unitPriceOfQuote,
} from './ingredient-price-history.service.js';
import { inOpenStore, lowStockSql } from './low-stock.js';

const INGREDIENTS_PAGE = '/inventory/ingredients';

const PRICE_CHANGE_THRESHOLD = 0.1;

const quoteColumns = {
  ingredientId: ingredientPriceHistory.ingredientId,
  price: ingredientPriceHistory.price,
  eligibleQuantity: ingredientPriceHistory.eligibleQuantity,
  eligibleQuantityUnitCode: ingredientPriceHistory.eligibleQuantityUnitCode,
};

const latestQuoteFirst = [
  ingredientPriceHistory.ingredientId,
  desc(ingredientPriceHistory.createdAt),
  desc(ingredientPriceHistory.id),
] as const;

@Injectable()
export class InventoryNotificationsService {
  private readonly logger = new Logger(InventoryNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  async notifyLowStockDigest(now = new Date()): Promise<number> {
    const [lowStock, { expiringToday, expired }] = await Promise.all([
      this.db
        .select({
          organizationId: ingredient.organizationId,
          name: ingredient.name,
          inventoryLevel: ingredient.inventoryLevel,
          lowStockThreshold: ingredient.lowStockThreshold,
          unitCode: ingredient.unitCode,
          supplierId: ingredient.supplierId,
          supplierName: supplier.name,
        })
        .from(ingredient)
        .leftJoin(supplier, eq(supplier.id, ingredient.supplierId))
        .where(and(lowStockSql, inOpenStore(this.db)))
        .orderBy(asc(supplier.name), asc(ingredient.sortOrder)),
      findExpiringIngredients(this.db, now),
    ]);
    const organizationIds = new Set(
      [...lowStock, ...expiringToday, ...expired].map(
        ({ organizationId }) => organizationId,
      ),
    );
    if (!organizationIds.size) return 0;

    const recipients = await this.db
      .select({
        organizationId: member.organizationId,
        email: user.email,
        lang: user.lang,
        storeName: organization.name,
        storeSlug: organization.slug,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(
        and(
          inArray(member.organizationId, [...organizationIds]),
          inArray(member.role, ['owner', 'admin']),
          eq(member.joinedAsPlatformAdmin, false),
          notBanned(now),
        ),
      );

    let notified = 0;
    for (const recipient of recipients) {
      const ofStore = <T extends { organizationId: string }>(rows: T[]) =>
        rows.filter(
          ({ organizationId }) => organizationId === recipient.organizationId,
        );
      const localizeExpiring = (rows: ExpiringIngredient[]) =>
        ofStore(rows).map(({ name, quantity, unitCode }) => ({
          name: localize(name, recipient.lang) ?? '',
          quantity,
          unitCode,
        }));
      const ingredients = ofStore(lowStock).map(
        ({ name, lowStockThreshold, ...row }) => ({
          ...row,
          name: localize(name, recipient.lang) ?? '',
          lowStockThreshold: lowStockThreshold!,
        }),
      );

      try {
        await this.mails.sendLowStockDigest({
          recipient,
          organizationName: recipient.storeName,
          path: `${INGREDIENTS_PAGE}?${new URLSearchParams({ organization: recipient.storeSlug, ...(ingredients.length > 0 && { lowStock: 'true' }) })}`,
          ingredients,
          expiringToday: localizeExpiring(expiringToday),
          expired: localizeExpiring(expired),
        });
        notified += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }

  async notifyPriceChangeDigest(now = new Date()): Promise<number> {
    const until = new Date(platformMidnight(now.getTime()));
    const since = new Date(until.getTime() - DAY_MS);

    const latest = await this.db
      .selectDistinctOn([ingredientPriceHistory.ingredientId], {
        ...quoteColumns,
        organizationId: ingredient.organizationId,
        name: ingredient.name,
        sortOrder: ingredient.sortOrder,
      })
      .from(ingredientPriceHistory)
      .innerJoin(
        ingredient,
        eq(ingredient.id, ingredientPriceHistory.ingredientId),
      )
      .where(
        and(
          gte(ingredientPriceHistory.createdAt, utcTimestampParam(since)),
          lt(ingredientPriceHistory.createdAt, utcTimestampParam(until)),
        ),
      )
      .orderBy(...latestQuoteFirst);
    if (!latest.length) return 0;

    const previous = await this.db
      .selectDistinctOn([ingredientPriceHistory.ingredientId], quoteColumns)
      .from(ingredientPriceHistory)
      .where(
        and(
          inArray(
            ingredientPriceHistory.ingredientId,
            latest.map(({ ingredientId }) => ingredientId),
          ),
          lt(ingredientPriceHistory.createdAt, utcTimestampParam(since)),
        ),
      )
      .orderBy(...latestQuoteFirst);
    const previousById = new Map(
      previous.map((quote) => [quote.ingredientId, quote]),
    );

    const changes = latest
      .flatMap((quote) => {
        const before = previousById.get(quote.ingredientId);
        const changeRate =
          before &&
          unitPriceChangeRate(
            unitPriceOfQuote(before),
            unitPriceOfQuote(quote),
          );

        return changeRate != null &&
          Math.abs(changeRate) >= PRICE_CHANGE_THRESHOLD
          ? [{ ...quote, changeRate }]
          : [];
      })
      .sort(
        (a, b) =>
          a.sortOrder - b.sortOrder ||
          a.ingredientId.localeCompare(b.ingredientId),
      );
    if (!changes.length) return 0;

    const recipients = await this.db
      .select({
        organizationId: member.organizationId,
        email: user.email,
        lang: user.lang,
        storeName: organization.name,
        storeSlug: organization.slug,
        currency: organization.currency,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(
        and(
          inArray(
            member.organizationId,
            changes.map(({ organizationId }) => organizationId),
          ),
          eq(member.role, 'owner'),
          notBanned(now),
        ),
      );

    let notified = 0;
    for (const recipient of recipients) {
      try {
        await this.mails.sendPriceChangeDigest({
          recipient,
          organizationName: recipient.storeName,
          currency: recipient.currency,
          path: `${INGREDIENTS_PAGE}?${new URLSearchParams({ organization: recipient.storeSlug })}`,
          threshold: PRICE_CHANGE_THRESHOLD,
          ingredients: changes
            .filter(
              ({ organizationId }) =>
                organizationId === recipient.organizationId,
            )
            .map(
              ({
                name,
                price,
                eligibleQuantity,
                eligibleQuantityUnitCode,
                changeRate,
              }) => ({
                name: localize(name, recipient.lang) ?? '',
                price,
                eligibleQuantity,
                eligibleQuantityUnitCode,
                changeRate,
              }),
            ),
        });
        notified += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }
}
