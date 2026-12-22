import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { catalogModifier, catalogModifierGroup } from '../db/schema/catalog.js';
import { menu, modifier } from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { ownedByStore } from './store-catalog-reads.js';

// 選項的門市設定與食譜都掛在本店覆寫列上；本店第一次設定時才建立，內容欄位留 null
export const ensureStoreModifier = async (
  tx: Pick<DrizzleDB, 'insert' | 'select'>,
  organizationId: string,
  catalogModifierId: string,
): Promise<string | null> => {
  const [found] = await tx
    .select({ menuId: menu.id, overrideId: modifier.id })
    .from(catalogModifier)
    .innerJoin(
      catalogModifierGroup,
      eq(catalogModifierGroup.id, catalogModifier.catalogModifierGroupId),
    )
    .innerJoin(menu, eq(menu.organizationId, organizationId))
    .leftJoin(
      modifier,
      and(
        eq(modifier.menuId, menu.id),
        eq(modifier.catalogModifierId, catalogModifier.id),
      ),
    )
    .where(
      and(
        eq(catalogModifier.id, catalogModifierId),
        ownedByStore(catalogModifierGroup.ownerOrganizationId, organizationId),
      ),
    )
    .for('key share', { of: catalogModifier });
  if (!found) return null;
  if (found.overrideId) return found.overrideId;

  await tx
    .insert(modifier)
    .values({ id: randomUUID(), menuId: found.menuId, catalogModifierId })
    .onConflictDoNothing({
      target: [modifier.menuId, modifier.catalogModifierId],
    });
  const [created] = await tx
    .select({ id: modifier.id })
    .from(modifier)
    .where(
      and(
        eq(modifier.menuId, found.menuId),
        eq(modifier.catalogModifierId, catalogModifierId),
      ),
    );

  return created.id;
};
