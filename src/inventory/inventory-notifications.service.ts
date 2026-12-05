import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, eq, inArray } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { ingredient, supplier } from '../db/schema/inventory.js';
import { member, organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';
import { localize } from '../menus/menus-public.service.js';

import {
  type ExpiringIngredient,
  findExpiringIngredients,
} from './expiring-lots.js';
import { lowStockSql } from './low-stock.js';

const LOW_STOCK_PAGE = '/inventory/ingredients';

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
        .where(lowStockSql)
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
          path: `${LOW_STOCK_PAGE}?${new URLSearchParams({ organization: recipient.storeSlug, ...(ingredients.length > 0 && { lowStock: 'true' }) })}`,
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
}
