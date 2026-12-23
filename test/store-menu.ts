import {
  catalogItem,
  catalogItemAddOn,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../src/db/schema/catalog.js';
import { menuItem, menuSection, modifier } from '../src/db/schema/menus.js';
import type { DrizzleDB } from '../src/drizzle/drizzle.module.js';

type StoreMenu = {
  sections?: (typeof catalogSection.$inferInsert &
    Omit<typeof menuSection.$inferInsert, 'catalogSectionId'>)[];
  items?: (typeof catalogItem.$inferInsert &
    Omit<typeof menuItem.$inferInsert, 'catalogItemId'>)[];
  modifierGroups?: (typeof catalogModifierGroup.$inferInsert)[];
  modifiers?: (typeof catalogModifier.$inferInsert &
    Omit<typeof modifier.$inferInsert, 'catalogModifierId'>)[];
  itemModifierGroups?: (typeof catalogItemModifierGroup.$inferInsert)[];
  addOns?: (typeof catalogItemAddOn.$inferInsert)[];
};

// 測試用的門市菜單：每個分類、品項與選項各建一列目錄，以及同 id 的本店設定列、上架列與覆寫列
export const seedStoreMenu = async (
  db: Pick<DrizzleDB, 'insert'>,
  {
    sections = [],
    items = [],
    modifierGroups = [],
    modifiers = [],
    itemModifierGroups = [],
    addOns = [],
  }: StoreMenu,
) => {
  if (sections.length) {
    await db.insert(catalogSection).values(sections);
    await db
      .insert(menuSection)
      .values(sections.map((row) => ({ ...row, catalogSectionId: row.id })));
  }
  if (items.length) {
    await db.insert(catalogItem).values(items);
    await db
      .insert(menuItem)
      .values(items.map((row) => ({ ...row, catalogItemId: row.id })));
  }
  if (modifierGroups.length)
    await db.insert(catalogModifierGroup).values(modifierGroups);
  if (modifiers.length) {
    await db.insert(catalogModifier).values(modifiers);
    await db
      .insert(modifier)
      .values(modifiers.map((row) => ({ ...row, catalogModifierId: row.id })));
  }
  if (itemModifierGroups.length)
    await db.insert(catalogItemModifierGroup).values(itemModifierGroups);
  if (addOns.length) await db.insert(catalogItemAddOn).values(addOns);
};
