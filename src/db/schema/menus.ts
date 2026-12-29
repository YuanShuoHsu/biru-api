// https://schema.org/Menu
// https://schema.org/MenuSection
// https://schema.org/MenuItem
// https://schema.org/Offer
// https://schema.org/NutritionInformation

import { relations, sql } from 'drizzle-orm';
import {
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
import type { LocalizedText } from './enums.js';
import { kitchenStation } from './kitchen-stations.js';
import { orderModeEnum } from './orders.js';
import { organization } from './organizations.js';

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
    extraDiningRules: jsonb('extra_dining_rules').$type<LocalizedText>(),
    image: text('image'),
    ...timestamps,
  },
  (table) => [unique('menu_organizationId_unique').on(table.organizationId)],
).enableRLS();

export type Menu = typeof menu.$inferSelect;

export const DINING_RULES_ID = 'brand';

export const diningRules = pgTable(
  'dining_rules',
  {
    id: text('id').primaryKey().default(DINING_RULES_ID),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    description: jsonb('description').notNull().$type<LocalizedText>(),
    ...timestamps,
  },
  (table) => [check('dining_rules_single_row', sql`${table.id} = 'brand'`)],
).enableRLS();

export type DiningRules = typeof diningRules.$inferSelect;

// https://schema.org/MenuSection
export const menuSection = pgTable(
  'menu_section',
  {
    id: text('id').primaryKey(),
    menuId: text('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    kitchenStationId: text('kitchen_station_id').references(
      () => kitchenStation.id,
      { onDelete: 'set null' },
    ),
    catalogSectionId: text('catalog_section_id')
      .notNull()
      .references(() => catalogSection.id),
    hidden: boolean('hidden').notNull().default(false),
    ...timestamps,
  },
  (table) => [
    index('menuSection_catalogSectionId_idx').on(table.catalogSectionId),
    uniqueIndex('menuSection_menuId_catalogSectionId_uidx').on(
      table.menuId,
      table.catalogSectionId,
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
    availableModes: orderModeEnum('available_modes')
      .array()
      .notNull()
      .default(orderModeEnum.enumValues),
    // null 時沿用所屬分類
    kitchenStationId: text('kitchen_station_id').references(
      () => kitchenStation.id,
      { onDelete: 'set null' },
    ),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id),
    ...timestamps,
  },
  (table) => [
    index('menuItem_catalogItemId_idx').on(table.catalogItemId),
    uniqueIndex('menuItem_menuId_catalogItemId_uidx').on(
      table.menuId,
      table.catalogItemId,
    ),
    index('menuItem_kitchenStationId_idx').on(table.kitchenStationId),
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
    menuItemId: text('menu_item_id')
      .notNull()
      .references(() => menuItem.id, { onDelete: 'cascade' }),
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
  (table) => [uniqueIndex('offer_menuItemId_uidx').on(table.menuItemId)],
).enableRLS();

export type Offer = typeof offer.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#Modifier
export const modifier = pgTable(
  'modifier',
  {
    id: text('id').primaryKey(),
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
    menuId: text('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    catalogModifierId: text('catalog_modifier_id')
      .notNull()
      .references(() => catalogModifier.id),
    ...timestamps,
  },
  (table) => [
    index('modifier_catalogModifierId_idx').on(table.catalogModifierId),
    uniqueIndex('modifier_menuId_catalogModifierId_uidx').on(
      table.menuId,
      table.catalogModifierId,
    ),
  ],
).enableRLS();

export type Modifier = typeof modifier.$inferSelect;

export const menuRelations = relations(menu, ({ one, many }) => ({
  organization: one(organization, {
    fields: [menu.organizationId],
    references: [organization.id],
  }),
  menuSections: many(menuSection),
  menuItems: many(menuItem),
}));

export const menuSectionRelations = relations(menuSection, ({ one }) => ({
  menu: one(menu, {
    fields: [menuSection.menuId],
    references: [menu.id],
  }),
}));

export const menuItemRelations = relations(menuItem, ({ one, many }) => ({
  menu: one(menu, {
    fields: [menuItem.menuId],
    references: [menu.id],
  }),
  offers: many(offer),
}));

export const offerRelations = relations(offer, ({ one }) => ({
  menuItem: one(menuItem, {
    fields: [offer.menuItemId],
    references: [menuItem.id],
  }),
}));

export const modifierRelations = relations(modifier, ({ one }) => ({
  catalogModifier: one(catalogModifier, {
    fields: [modifier.catalogModifierId],
    references: [catalogModifier.id],
  }),
}));
