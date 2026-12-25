import { Inject, Injectable, Logger } from '@nestjs/common';

import { eq, inArray, or, sql } from 'drizzle-orm';

import {
  catalogItem,
  catalogItemModifierGroup,
  catalogModifier,
  catalogSection,
} from '../db/schema/catalog.js';
import { menu, menuItem } from '../db/schema/menus.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';

type ChangedCatalog = {
  itemIds?: string[];
  modifierGroupIds?: string[];
  modifierIds?: string[];
  sectionIds?: string[];
};

export const organizationIdsListing = async (
  db: DrizzleDB,
  {
    itemIds = [],
    modifierGroupIds = [],
    modifierIds = [],
    sectionIds = [],
  }: ChangedCatalog,
): Promise<string[]> => {
  const rows = await db
    .selectDistinct({ id: menu.organizationId })
    .from(menuItem)
    .innerJoin(menu, eq(menu.id, menuItem.menuId))
    .innerJoin(catalogItem, eq(catalogItem.id, menuItem.catalogItemId))
    .where(
      or(
        inArray(catalogItem.id, itemIds),
        inArray(
          catalogItem.id,
          db
            .select({ id: catalogItemModifierGroup.catalogItemId })
            .from(catalogItemModifierGroup)
            .where(
              or(
                inArray(
                  catalogItemModifierGroup.catalogModifierGroupId,
                  modifierGroupIds,
                ),
                inArray(
                  catalogItemModifierGroup.catalogModifierGroupId,
                  db
                    .select({ id: catalogModifier.catalogModifierGroupId })
                    .from(catalogModifier)
                    .where(inArray(catalogModifier.id, modifierIds)),
                ),
              ),
            ),
        ),
        sql`${catalogItem.catalogSectionId} IN (
          WITH RECURSIVE descendants AS (
            SELECT id FROM catalog_section
            WHERE ${inArray(catalogSection.id, sectionIds)}
            UNION
            SELECT s.id FROM catalog_section s
            JOIN descendants d ON s.parent_catalog_section_id = d.id
          )
          SELECT id FROM descendants
        )`,
      ),
    );

  return rows.map(({ id }) => id);
};

@Injectable()
export class CatalogMenuEventsService {
  private readonly logger = new Logger(CatalogMenuEventsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly menuStockService: MenuStockService,
  ) {}

  async push(changed: ChangedCatalog): Promise<void> {
    try {
      for (const id of await organizationIdsListing(this.db, changed))
        await this.menuStockService.refresh(id, true);
    } catch (error) {
      this.logger.error('Failed to push catalog changes to stores', error);
    }
  }
}
