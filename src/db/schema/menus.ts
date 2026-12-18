// https://schema.org/Menu
// https://schema.org/MenuSection
// https://schema.org/MenuItem
// https://schema.org/Offer
// https://schema.org/NutritionInformation

import { relations, sql } from 'drizzle-orm';
import {
  AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { catalogItem, catalogModifier, catalogSection } from './catalog.js';
import { timestamps } from './columns.helpers.js';
import {
  restrictedDietEnum,
  servingTemperatureEnum,
  servingTemperatureLevelEnum,
  sweetnessEnum,
  sweetnessLevelEnum,
  type LocalizedText,
} from './enums.js';
import { kitchenStation } from './kitchen-stations.js';
import { orderModeEnum } from './orders.js';
import { organization } from './organizations.js';
import { printer } from './printers.js';

// https://schema.org/ItemAvailability
export const itemAvailabilityEnum = pgEnum('item_availability', [
  'InStock',
  'SoldOut',
  'Discontinued',
]);
export type ItemAvailability = (typeof itemAvailabilityEnum.enumValues)[number];

// https://schema.org/Menu
export const menu = pgTable(
  'menu',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    description: jsonb('description').$type<LocalizedText>(),
    image: text('image'),
    ...timestamps,
  },
  (table) => [unique('menu_organizationId_unique').on(table.organizationId)],
).enableRLS();

export type Menu = typeof menu.$inferSelect;

// https://schema.org/MenuSection
export const menuSection = pgTable(
  'menu_section',
  {
    id: text('id').primaryKey(),
    menuId: text('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    parentSectionId: text('parent_section_id').references(
      (): AnyPgColumn => menuSection.id,
      { onDelete: 'cascade' },
    ),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    description: jsonb('description').$type<LocalizedText>(),
    image: text('image'),
    // null 時沿用上層分類，最上層也沒設就印到預設工作單印表機
    orderTicketPrinterId: text('order_ticket_printer_id').references(
      (): AnyPgColumn => printer.id,
      { onDelete: 'set null' },
    ),
    kitchenStationId: text('kitchen_station_id').references(
      () => kitchenStation.id,
      { onDelete: 'set null' },
    ),
    sortOrder: integer('sort_order').notNull().default(0),
    catalogSectionId: text('catalog_section_id').references(
      () => catalogSection.id,
    ),
    hidden: boolean('hidden').notNull().default(false),
    ...timestamps,
  },
  (table) => [
    index('menuSection_catalogSectionId_idx').on(table.catalogSectionId),
    uniqueIndex('menuSection_menuId_catalogSectionId_uidx').on(
      table.menuId,
      table.catalogSectionId,
    ),
    index('menuSection_parentSectionId_idx').on(table.parentSectionId),
    index('menuSection_orderTicketPrinterId_idx').on(
      table.orderTicketPrinterId,
    ),
    index('menuSection_kitchenStationId_idx').on(table.kitchenStationId),
  ],
).enableRLS();

export type MenuSection = typeof menuSection.$inferSelect;

// https://schema.org/NutritionInformation
export interface NutritionInformation {
  calories?: string;
  carbohydrateContent?: string;
  cholesterolContent?: string;
  fatContent?: string;
  fiberContent?: string;
  proteinContent?: string;
  saturatedFatContent?: string;
  servingSize?: string;
  sodiumContent?: string;
  sugarContent?: string;
  transFatContent?: string;
  unsaturatedFatContent?: string;
}

// https://schema.org/MenuItem
export const menuItem = pgTable(
  'menu_item',
  {
    id: text('id').primaryKey(),
    menuId: text('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    menuSectionId: text('menu_section_id').references(() => menuSection.id, {
      onDelete: 'cascade',
    }),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    description: jsonb('description').$type<LocalizedText>(),
    image: text('image'),
    suitableForDiet: restrictedDietEnum('suitable_for_diet').array(),
    // 可供應的溫度；空陣列代表不適用（如餐點）
    servingTemperatures: servingTemperatureEnum('serving_temperatures')
      .array()
      .notNull()
      .default([]),
    // 推薦的溫度細項，須屬於可供應的冷熱；只在點餐時標示，不自動帶入
    recommendedServingTemperatureLevel: servingTemperatureLevelEnum(
      'recommended_serving_temperature_level',
    ),
    sweetness: sweetnessEnum('sweetness').notNull().default('NotApplicable'),
    // 甜度固定時的等級；其他情況為 null
    fixedSweetnessLevel: sweetnessLevelEnum('fixed_sweetness_level'),
    // 推薦的甜度，僅甜度可調時可設；只在點餐時標示，不自動帶入
    recommendedSweetnessLevel: sweetnessLevelEnum(
      'recommended_sweetness_level',
    ),
    availableModes: orderModeEnum('available_modes')
      .array()
      .notNull()
      .default(orderModeEnum.enumValues),
    nutrition: jsonb('nutrition').$type<NutritionInformation>(),
    // null 時沿用所屬分類
    orderTicketPrinterId: text('order_ticket_printer_id').references(
      (): AnyPgColumn => printer.id,
      { onDelete: 'set null' },
    ),
    kitchenStationId: text('kitchen_station_id').references(
      () => kitchenStation.id,
      { onDelete: 'set null' },
    ),
    sortOrder: integer('sort_order').notNull().default(0),
    catalogItemId: text('catalog_item_id').references(() => catalogItem.id),
    ...timestamps,
  },
  (table) => [
    index('menuItem_catalogItemId_idx').on(table.catalogItemId),
    uniqueIndex('menuItem_menuId_catalogItemId_uidx').on(
      table.menuId,
      table.catalogItemId,
    ),
    index('menuItem_menuSectionId_idx').on(table.menuSectionId),
    index('menuItem_orderTicketPrinterId_idx').on(table.orderTicketPrinterId),
    index('menuItem_kitchenStationId_idx').on(table.kitchenStationId),
    check(
      'menuItem_fixed_sweetness_level',
      sql`(${table.sweetness} = 'Fixed') = (${table.fixedSweetnessLevel} IS NOT NULL)`,
    ),
    check(
      'menuItem_recommended_sweetness_level',
      sql`${table.recommendedSweetnessLevel} IS NULL OR ${table.sweetness} = 'Adjustable'`,
    ),
  ],
).enableRLS();

export type MenuItem = typeof menuItem.$inferSelect;

// https://schema.org/QuantitativeValue
export interface QuantitativeValue {
  maxValue?: number;
  unitText?: string;
  value?: number;
}

export type EligibleQuantity = Required<Pick<QuantitativeValue, 'maxValue'>>;

// https://schema.org/PriceSpecification
export interface PriceSpecification {
  price: string;
  validFrom?: string;
  validThrough?: string;
}

// https://schema.org/Offer
export const offer = pgTable(
  'offer',
  {
    id: text('id').primaryKey(),
    menuItemId: text('menu_item_id').references(() => menuItem.id, {
      onDelete: 'cascade',
    }),
    menuSectionId: text('menu_section_id').references(() => menuSection.id, {
      onDelete: 'cascade',
    }),
    price: numeric('price', { precision: 10, scale: 2 }),
    availability: itemAvailabilityEnum('availability').default('InStock'),
    // 系統因剩餘數量歸零而改成售完；補回數量後只會自動恢復這種，不動店員手動設的售完
    autoSoldOut: boolean('auto_sold_out').notNull().default(false),
    availableHours: text('available_hours'),
    deliveryLeadTimeMinutes: integer('delivery_lead_time_minutes'),
    inventoryLevel: jsonb('inventory_level').$type<QuantitativeValue>(),
    dailyLimit: integer('daily_limit'),
    dailyLimitResetOn: date('daily_limit_reset_on'),
    // https://schema.org/eligibleQuantity
    eligibleQuantity: jsonb('eligible_quantity').$type<EligibleQuantity>(),
    priceSpecification: jsonb(
      'price_specification',
    ).$type<PriceSpecification>(),
    ...timestamps,
  },
  (table) => [
    index('offer_menuItemId_idx').on(table.menuItemId),
    index('offer_menuSectionId_idx').on(table.menuSectionId),
  ],
).enableRLS();

export type Offer = typeof offer.$inferSelect;

// https://schema.org/MenuItem menuAddOn property
export const menuItemAddOn = pgTable(
  'menu_item_add_on',
  {
    id: text('id').primaryKey(),
    menuItemId: text('menu_item_id')
      .notNull()
      .references(() => menuItem.id, { onDelete: 'cascade' }),
    addOnMenuItemId: text('add_on_menu_item_id').references(() => menuItem.id, {
      onDelete: 'cascade',
    }),
    addOnMenuSectionId: text('add_on_menu_section_id').references(
      () => menuSection.id,
      { onDelete: 'cascade' },
    ),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('menuItemAddOn_addOnMenuItemId_idx').on(table.addOnMenuItemId),
    index('menuItemAddOn_addOnMenuSectionId_idx').on(table.addOnMenuSectionId),
    uniqueIndex('menuItemAddOn_menuItemId_addOnMenuItemId_uidx').on(
      table.menuItemId,
      table.addOnMenuItemId,
    ),
    uniqueIndex('menuItemAddOn_menuItemId_addOnMenuSectionId_uidx').on(
      table.menuItemId,
      table.addOnMenuSectionId,
    ),
  ],
).enableRLS();

export type MenuItemAddOn = typeof menuItemAddOn.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#ModifierGroup
export const modifierGroup = pgTable(
  'modifier_group',
  {
    id: text('id').primaryKey(),
    menuId: text('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    displayName: jsonb('display_name').notNull().$type<LocalizedText>(),
    minSelectionCount: integer('min_selection_count').notNull().default(0),
    maxSelectionCount: integer('max_selection_count'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [index('modifierGroup_menuId_idx').on(table.menuId)],
).enableRLS();

export type ModifierGroup = typeof modifierGroup.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#Modifier
export const modifier = pgTable(
  'modifier',
  {
    id: text('id').primaryKey(),
    modifierGroupId: text('modifier_group_id')
      .notNull()
      .references(() => modifierGroup.id, { onDelete: 'cascade' }),
    displayName: jsonb('display_name').notNull().$type<LocalizedText>(),
    image: text('image'),
    priceAdjustment: numeric('price_adjustment', { precision: 10, scale: 2 }),
    availability: itemAvailabilityEnum('availability').default('InStock'),
    autoSoldOut: boolean('auto_sold_out').notNull().default(false),
    availableModes: orderModeEnum('available_modes')
      .array()
      .notNull()
      .default(orderModeEnum.enumValues),
    inventoryLevel: jsonb('inventory_level').$type<QuantitativeValue>(),
    dailyLimit: integer('daily_limit'),
    dailyLimitResetOn: date('daily_limit_reset_on'),
    // https://schema.org/eligibleQuantity
    eligibleQuantity: jsonb('eligible_quantity').$type<EligibleQuantity>(),
    sortOrder: integer('sort_order').notNull().default(0),
    menuId: text('menu_id').references(() => menu.id, { onDelete: 'cascade' }),
    catalogModifierId: text('catalog_modifier_id').references(
      () => catalogModifier.id,
    ),
    ...timestamps,
  },
  (table) => [
    index('modifier_modifierGroupId_idx').on(table.modifierGroupId),
    index('modifier_catalogModifierId_idx').on(table.catalogModifierId),
    uniqueIndex('modifier_menuId_catalogModifierId_uidx').on(
      table.menuId,
      table.catalogModifierId,
    ),
  ],
).enableRLS();

export type Modifier = typeof modifier.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#Item
export const menuItemModifierGroup = pgTable(
  'menu_item_modifier_group',
  {
    id: text('id').primaryKey(),
    menuItemId: text('menu_item_id')
      .notNull()
      .references(() => menuItem.id, { onDelete: 'cascade' }),
    modifierGroupId: text('modifier_group_id')
      .notNull()
      .references(() => modifierGroup.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('menuItemModifierGroup_modifierGroupId_idx').on(
      table.modifierGroupId,
    ),
    uniqueIndex('menuItemModifierGroup_menuItemId_modifierGroupId_uidx').on(
      table.menuItemId,
      table.modifierGroupId,
    ),
  ],
).enableRLS();

export type MenuItemModifierGroup = typeof menuItemModifierGroup.$inferSelect;

export const menuRelations = relations(menu, ({ one, many }) => ({
  organization: one(organization, {
    fields: [menu.organizationId],
    references: [organization.id],
  }),
  menuSections: many(menuSection),
  menuItems: many(menuItem),
  modifierGroups: many(modifierGroup),
}));

export const menuSectionRelations = relations(menuSection, ({ one, many }) => ({
  menu: one(menu, {
    fields: [menuSection.menuId],
    references: [menu.id],
  }),
  parentSection: one(menuSection, {
    fields: [menuSection.parentSectionId],
    references: [menuSection.id],
    relationName: 'parentSection',
  }),
  subSections: many(menuSection, { relationName: 'parentSection' }),
  menuItems: many(menuItem),
  offers: many(offer),
}));

export const menuItemRelations = relations(menuItem, ({ one, many }) => ({
  menu: one(menu, {
    fields: [menuItem.menuId],
    references: [menu.id],
  }),
  menuSection: one(menuSection, {
    fields: [menuItem.menuSectionId],
    references: [menuSection.id],
  }),
  offers: many(offer),
  addOns: many(menuItemAddOn, { relationName: 'menuItemAddOns' }),
  modifierGroups: many(menuItemModifierGroup),
}));

export const offerRelations = relations(offer, ({ one }) => ({
  menuItem: one(menuItem, {
    fields: [offer.menuItemId],
    references: [menuItem.id],
  }),
  menuSection: one(menuSection, {
    fields: [offer.menuSectionId],
    references: [menuSection.id],
  }),
}));

export const menuItemAddOnRelations = relations(menuItemAddOn, ({ one }) => ({
  menuItem: one(menuItem, {
    fields: [menuItemAddOn.menuItemId],
    references: [menuItem.id],
    relationName: 'menuItemAddOns',
  }),
  addOnMenuItem: one(menuItem, {
    fields: [menuItemAddOn.addOnMenuItemId],
    references: [menuItem.id],
  }),
  addOnMenuSection: one(menuSection, {
    fields: [menuItemAddOn.addOnMenuSectionId],
    references: [menuSection.id],
  }),
}));

export const modifierGroupRelations = relations(
  modifierGroup,
  ({ one, many }) => ({
    menu: one(menu, {
      fields: [modifierGroup.menuId],
      references: [menu.id],
    }),
    modifiers: many(modifier),
    menuItems: many(menuItemModifierGroup),
  }),
);

export const modifierRelations = relations(modifier, ({ one }) => ({
  modifierGroup: one(modifierGroup, {
    fields: [modifier.modifierGroupId],
    references: [modifierGroup.id],
  }),
  catalogModifier: one(catalogModifier, {
    fields: [modifier.catalogModifierId],
    references: [catalogModifier.id],
  }),
}));

export const menuItemModifierGroupRelations = relations(
  menuItemModifierGroup,
  ({ one }) => ({
    menuItem: one(menuItem, {
      fields: [menuItemModifierGroup.menuItemId],
      references: [menuItem.id],
    }),
    modifierGroup: one(modifierGroup, {
      fields: [menuItemModifierGroup.modifierGroupId],
      references: [modifierGroup.id],
    }),
  }),
);
