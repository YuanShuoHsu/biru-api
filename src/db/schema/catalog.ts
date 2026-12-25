import { relations, sql } from 'drizzle-orm';
import {
  AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import {
  cupSealEnum,
  cupSizeEnum,
  restrictedDietEnum,
  servingTemperatureEnum,
  servingTemperatureLevelEnum,
  spiceLevelEnum,
  staffBenefitEnum,
  sweetnessEnum,
  sweetnessLevelEnum,
  type CupSize,
  type LocalizedText,
} from './enums.js';
import type { NutritionInformation, PriceSpecification } from './menus.js';
import { organization } from './organizations.js';

// https://schema.org/MenuSection
export const catalogSection = pgTable(
  'catalog_section',
  {
    id: text('id').primaryKey(),
    ownerOrganizationId: text('owner_organization_id').references(
      () => organization.id,
      { onDelete: 'cascade' },
    ),
    parentCatalogSectionId: text('parent_catalog_section_id').references(
      (): AnyPgColumn => catalogSection.id,
      { onDelete: 'cascade' },
    ),
    name: jsonb('name').notNull().$type<LocalizedText>(),
    description: jsonb('description').$type<LocalizedText>(),
    image: text('image'),
    // 其下品項算哪一種員工免費額度；null 時沿用上層分類，最上層為 null 則不適用
    staffBenefit: staffBenefitEnum('staff_benefit'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogSection_ownerOrganizationId_idx').on(
      table.ownerOrganizationId,
    ),
    index('catalogSection_parentCatalogSectionId_idx').on(
      table.parentCatalogSectionId,
    ),
  ],
).enableRLS();

export type CatalogSection = typeof catalogSection.$inferSelect;

export type DrinkFacts = {
  cupSize: CupSize;
  caffeineMaxMg: number | null;
  sugarMaxG: number | null;
  caloriesMaxKcal: number | null;
};

export type IngredientOrigins = Partial<Record<'tea' | 'coffee', string[]>>;

// https://schema.org/MenuItem
export const catalogItem = pgTable(
  'catalog_item',
  {
    id: text('id').primaryKey(),
    ownerOrganizationId: text('owner_organization_id').references(
      () => organization.id,
      { onDelete: 'cascade' },
    ),
    catalogSectionId: text('catalog_section_id').references(
      () => catalogSection.id,
      { onDelete: 'cascade' },
    ),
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
    // 推薦的辣度，須是品項連結的辣度群組裡有的等級；只在點餐時標示，不自動帶入
    recommendedSpiceLevel: spiceLevelEnum('recommended_spice_level'),
    // 不能調辣度的辣味品項的辣度；有值時品項不能連結辣度群組
    fixedSpiceLevel: spiceLevelEnum('fixed_spice_level'),
    nutrition: jsonb('nutrition').$type<NutritionInformation>(),
    drinkFacts: jsonb('drink_facts')
      .notNull()
      .default([])
      .$type<DrinkFacts[]>(),
    ingredientOrigins: jsonb('ingredient_origins').$type<IngredientOrigins>(),
    suggestedPrice: numeric('suggested_price', { precision: 10, scale: 2 }),
    priceSpecification: jsonb(
      'price_specification',
    ).$type<PriceSpecification>(),
    discontinued: boolean('discontinued').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogItem_ownerOrganizationId_idx').on(table.ownerOrganizationId),
    index('catalogItem_catalogSectionId_idx').on(table.catalogSectionId),
    check(
      'catalogItem_fixed_sweetness_level',
      sql`(${table.sweetness} = 'Fixed') = (${table.fixedSweetnessLevel} IS NOT NULL)`,
    ),
    check(
      'catalogItem_recommended_sweetness_level',
      sql`${table.recommendedSweetnessLevel} IS NULL OR ${table.sweetness} = 'Adjustable'`,
    ),
    check(
      'catalogItem_spice_level',
      sql`${table.recommendedSpiceLevel} IS NULL OR ${table.fixedSpiceLevel} IS NULL`,
    ),
  ],
).enableRLS();

export type CatalogItem = typeof catalogItem.$inferSelect;

// https://schema.org/MenuItem menuAddOn property
export const catalogItemAddOn = pgTable(
  'catalog_item_add_on',
  {
    id: text('id').primaryKey(),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id, { onDelete: 'cascade' }),
    addOnCatalogItemId: text('add_on_catalog_item_id').references(
      () => catalogItem.id,
      { onDelete: 'cascade' },
    ),
    addOnCatalogSectionId: text('add_on_catalog_section_id').references(
      () => catalogSection.id,
      { onDelete: 'cascade' },
    ),
    // 加購價；null 為原價
    price: numeric('price', { precision: 10, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    check('catalogItemAddOn_price', sql`${table.price} >= 0`),
    index('catalogItemAddOn_addOnCatalogItemId_idx').on(
      table.addOnCatalogItemId,
    ),
    index('catalogItemAddOn_addOnCatalogSectionId_idx').on(
      table.addOnCatalogSectionId,
    ),
    uniqueIndex('catalogItemAddOn_catalogItemId_addOnCatalogItemId_uidx').on(
      table.catalogItemId,
      table.addOnCatalogItemId,
    ),
    uniqueIndex('catalogItemAddOn_catalogItemId_addOnCatalogSectionId_uidx').on(
      table.catalogItemId,
      table.addOnCatalogSectionId,
    ),
  ],
).enableRLS();

export type CatalogItemAddOn = typeof catalogItemAddOn.$inferSelect;

export const catalogItemComboGroup = pgTable(
  'catalog_item_combo_group',
  {
    id: text('id').primaryKey(),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id, { onDelete: 'cascade' }),
    displayName: jsonb('display_name').notNull().$type<LocalizedText>(),
    minSelectionCount: integer('min_selection_count').notNull().default(1),
    maxSelectionCount: integer('max_selection_count').notNull().default(1),
    // 套餐價已含的單點價；選到更貴的品項時補差額，null 為不補
    includedPrice: numeric('included_price', { precision: 10, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogItemComboGroup_catalogItemId_idx').on(table.catalogItemId),
    check(
      'catalogItemComboGroup_selection_count',
      sql`${table.minSelectionCount} >= 0 AND ${table.maxSelectionCount} >= 1 AND ${table.minSelectionCount} <= ${table.maxSelectionCount}`,
    ),
    check(
      'catalogItemComboGroup_included_price',
      sql`${table.includedPrice} >= 0`,
    ),
  ],
).enableRLS();

export type CatalogItemComboGroup = typeof catalogItemComboGroup.$inferSelect;

export const catalogItemComboChoice = pgTable(
  'catalog_item_combo_choice',
  {
    id: text('id').primaryKey(),
    catalogItemComboGroupId: text('catalog_item_combo_group_id')
      .notNull()
      .references(() => catalogItemComboGroup.id, { onDelete: 'cascade' }),
    choiceCatalogItemId: text('choice_catalog_item_id').references(
      () => catalogItem.id,
      { onDelete: 'cascade' },
    ),
    choiceCatalogSectionId: text('choice_catalog_section_id').references(
      () => catalogSection.id,
      { onDelete: 'cascade' },
    ),
    // 指定的加價，優先於群組的 included_price；null 為依群組計算
    priceAdjustment: numeric('price_adjustment', { precision: 10, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogItemComboChoice_choiceCatalogItemId_idx').on(
      table.choiceCatalogItemId,
    ),
    index('catalogItemComboChoice_choiceCatalogSectionId_idx').on(
      table.choiceCatalogSectionId,
    ),
    uniqueIndex('catalogItemComboChoice_groupId_choiceCatalogItemId_uidx').on(
      table.catalogItemComboGroupId,
      table.choiceCatalogItemId,
    ),
    uniqueIndex(
      'catalogItemComboChoice_groupId_choiceCatalogSectionId_uidx',
    ).on(table.catalogItemComboGroupId, table.choiceCatalogSectionId),
    check(
      'catalogItemComboChoice_one_target',
      sql`num_nonnulls(${table.choiceCatalogItemId}, ${table.choiceCatalogSectionId}) = 1`,
    ),
    check(
      'catalogItemComboChoice_price_adjustment',
      sql`${table.priceAdjustment} >= 0`,
    ),
  ],
).enableRLS();

export type CatalogItemComboChoice = typeof catalogItemComboChoice.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#ModifierGroup
export const catalogModifierGroup = pgTable(
  'catalog_modifier_group',
  {
    id: text('id').primaryKey(),
    ownerOrganizationId: text('owner_organization_id').references(
      () => organization.id,
      { onDelete: 'cascade' },
    ),
    displayName: jsonb('display_name').notNull().$type<LocalizedText>(),
    minSelectionCount: integer('min_selection_count').notNull().default(0),
    maxSelectionCount: integer('max_selection_count'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogModifierGroup_ownerOrganizationId_idx').on(
      table.ownerOrganizationId,
    ),
  ],
).enableRLS();

export type CatalogModifierGroup = typeof catalogModifierGroup.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#Modifier
export const catalogModifier = pgTable(
  'catalog_modifier',
  {
    id: text('id').primaryKey(),
    catalogModifierGroupId: text('catalog_modifier_group_id')
      .notNull()
      .references(() => catalogModifierGroup.id, { onDelete: 'cascade' }),
    displayName: jsonb('display_name').notNull().$type<LocalizedText>(),
    image: text('image'),
    priceAdjustment: numeric('price_adjustment', { precision: 10, scale: 2 }),
    customerProvidedCup: boolean('customer_provided_cup')
      .notNull()
      .default(false),
    cupSize: cupSizeEnum('cup_size'),
    cupSeal: cupSealEnum('cup_seal'),
    servingTemperatures: servingTemperatureEnum('serving_temperatures').array(),
    // 辣度群組裡這個選項代表的辣度；其他選項為 null
    spiceLevel: spiceLevelEnum('spice_level'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogModifier_catalogModifierGroupId_idx').on(
      table.catalogModifierGroupId,
    ),
    uniqueIndex('catalogModifier_catalogModifierGroupId_spiceLevel_uidx').on(
      table.catalogModifierGroupId,
      table.spiceLevel,
    ),
  ],
).enableRLS();

export type CatalogModifier = typeof catalogModifier.$inferSelect;

// https://docs.cloud.google.com/food-ai/reference/rest/v1beta/projects.locations.menus#Item
export const catalogItemModifierGroup = pgTable(
  'catalog_item_modifier_group',
  {
    id: text('id').primaryKey(),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id, { onDelete: 'cascade' }),
    catalogModifierGroupId: text('catalog_modifier_group_id')
      .notNull()
      .references(() => catalogModifierGroup.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogItemModifierGroup_catalogModifierGroupId_idx').on(
      table.catalogModifierGroupId,
    ),
    uniqueIndex(
      'catalogItemModifierGroup_catalogItemId_catalogModifierGroupId_uidx',
    ).on(table.catalogItemId, table.catalogModifierGroupId),
  ],
).enableRLS();

export type CatalogItemModifierGroup =
  typeof catalogItemModifierGroup.$inferSelect;

export const catalogItemExcludedModifier = pgTable(
  'catalog_item_excluded_modifier',
  {
    id: text('id').primaryKey(),
    catalogItemId: text('catalog_item_id')
      .notNull()
      .references(() => catalogItem.id, { onDelete: 'cascade' }),
    catalogModifierId: text('catalog_modifier_id')
      .notNull()
      .references(() => catalogModifier.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    index('catalogItemExcludedModifier_catalogModifierId_idx').on(
      table.catalogModifierId,
    ),
    uniqueIndex(
      'catalogItemExcludedModifier_catalogItemId_catalogModifierId_uidx',
    ).on(table.catalogItemId, table.catalogModifierId),
  ],
).enableRLS();

export type CatalogItemExcludedModifier =
  typeof catalogItemExcludedModifier.$inferSelect;

export const catalogMediaTypeEnum = pgEnum('catalog_media_type', [
  'image',
  'video',
  'model',
]);

// 封面（catalog_item.image、catalog_modifier.image）之後的輪播內容；
// 影片與 3D 模型的檔案在 url，image 是它們的預覽圖
export const catalogMedia = pgTable(
  'catalog_media',
  {
    id: text('id').primaryKey(),
    catalogItemId: text('catalog_item_id').references(() => catalogItem.id, {
      onDelete: 'cascade',
    }),
    catalogModifierId: text('catalog_modifier_id').references(
      () => catalogModifier.id,
      { onDelete: 'cascade' },
    ),
    type: catalogMediaTypeEnum('type').notNull().default('image'),
    image: text('image').notNull(),
    url: text('url'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    index('catalogMedia_catalogItemId_idx').on(table.catalogItemId),
    index('catalogMedia_catalogModifierId_idx').on(table.catalogModifierId),
    check(
      'catalogMedia_one_owner',
      sql`num_nonnulls(${table.catalogItemId}, ${table.catalogModifierId}) = 1`,
    ),
    check(
      'catalogMedia_url',
      sql`(${table.type} = 'image') = (${table.url} IS NULL)`,
    ),
  ],
).enableRLS();

export type CatalogMedia = typeof catalogMedia.$inferSelect;

export const catalogModifierRuleKindEnum = pgEnum(
  'catalog_modifier_rule_kind',
  ['requires', 'excludes'],
);

export type CatalogModifierRuleKind =
  (typeof catalogModifierRuleKindEnum.enumValues)[number];

export const catalogModifierRule = pgTable(
  'catalog_modifier_rule',
  {
    id: text('id').primaryKey(),
    catalogModifierId: text('catalog_modifier_id')
      .notNull()
      .references(() => catalogModifier.id, { onDelete: 'cascade' }),
    otherCatalogModifierId: text('other_catalog_modifier_id')
      .notNull()
      .references(() => catalogModifier.id, { onDelete: 'cascade' }),
    kind: catalogModifierRuleKindEnum('kind').notNull(),
    ...timestamps,
  },
  (table) => [
    index('catalogModifierRule_otherCatalogModifierId_idx').on(
      table.otherCatalogModifierId,
    ),
    uniqueIndex('catalogModifierRule_catalogModifierId_otherId_uidx').on(
      table.catalogModifierId,
      table.otherCatalogModifierId,
    ),
    check(
      'catalogModifierRule_not_self',
      sql`${table.catalogModifierId} <> ${table.otherCatalogModifierId}`,
    ),
  ],
).enableRLS();

export type CatalogModifierRule = typeof catalogModifierRule.$inferSelect;

export const catalogSectionRelations = relations(
  catalogSection,
  ({ one, many }) => ({
    ownerOrganization: one(organization, {
      fields: [catalogSection.ownerOrganizationId],
      references: [organization.id],
    }),
    parentCatalogSection: one(catalogSection, {
      fields: [catalogSection.parentCatalogSectionId],
      references: [catalogSection.id],
      relationName: 'parentCatalogSection',
    }),
    subSections: many(catalogSection, {
      relationName: 'parentCatalogSection',
    }),
    catalogItems: many(catalogItem),
  }),
);

export const catalogItemRelations = relations(catalogItem, ({ one, many }) => ({
  ownerOrganization: one(organization, {
    fields: [catalogItem.ownerOrganizationId],
    references: [organization.id],
  }),
  catalogSection: one(catalogSection, {
    fields: [catalogItem.catalogSectionId],
    references: [catalogSection.id],
  }),
  addOns: many(catalogItemAddOn, { relationName: 'catalogItemAddOns' }),
  comboGroups: many(catalogItemComboGroup),
  modifierGroups: many(catalogItemModifierGroup),
  excludedModifiers: many(catalogItemExcludedModifier),
  media: many(catalogMedia),
}));

export const catalogItemAddOnRelations = relations(
  catalogItemAddOn,
  ({ one }) => ({
    catalogItem: one(catalogItem, {
      fields: [catalogItemAddOn.catalogItemId],
      references: [catalogItem.id],
      relationName: 'catalogItemAddOns',
    }),
    addOnCatalogItem: one(catalogItem, {
      fields: [catalogItemAddOn.addOnCatalogItemId],
      references: [catalogItem.id],
    }),
    addOnCatalogSection: one(catalogSection, {
      fields: [catalogItemAddOn.addOnCatalogSectionId],
      references: [catalogSection.id],
    }),
  }),
);

export const catalogItemComboGroupRelations = relations(
  catalogItemComboGroup,
  ({ one, many }) => ({
    catalogItem: one(catalogItem, {
      fields: [catalogItemComboGroup.catalogItemId],
      references: [catalogItem.id],
    }),
    choices: many(catalogItemComboChoice),
  }),
);

export const catalogItemComboChoiceRelations = relations(
  catalogItemComboChoice,
  ({ one }) => ({
    catalogItemComboGroup: one(catalogItemComboGroup, {
      fields: [catalogItemComboChoice.catalogItemComboGroupId],
      references: [catalogItemComboGroup.id],
    }),
    choiceCatalogItem: one(catalogItem, {
      fields: [catalogItemComboChoice.choiceCatalogItemId],
      references: [catalogItem.id],
    }),
    choiceCatalogSection: one(catalogSection, {
      fields: [catalogItemComboChoice.choiceCatalogSectionId],
      references: [catalogSection.id],
    }),
  }),
);

export const catalogModifierGroupRelations = relations(
  catalogModifierGroup,
  ({ one, many }) => ({
    ownerOrganization: one(organization, {
      fields: [catalogModifierGroup.ownerOrganizationId],
      references: [organization.id],
    }),
    modifiers: many(catalogModifier),
    catalogItems: many(catalogItemModifierGroup),
  }),
);

export const catalogModifierRelations = relations(
  catalogModifier,
  ({ one, many }) => ({
    catalogModifierGroup: one(catalogModifierGroup, {
      fields: [catalogModifier.catalogModifierGroupId],
      references: [catalogModifierGroup.id],
    }),
    rules: many(catalogModifierRule, { relationName: 'catalogModifierRules' }),
    media: many(catalogMedia),
  }),
);

export const catalogItemModifierGroupRelations = relations(
  catalogItemModifierGroup,
  ({ one }) => ({
    catalogItem: one(catalogItem, {
      fields: [catalogItemModifierGroup.catalogItemId],
      references: [catalogItem.id],
    }),
    catalogModifierGroup: one(catalogModifierGroup, {
      fields: [catalogItemModifierGroup.catalogModifierGroupId],
      references: [catalogModifierGroup.id],
    }),
  }),
);

export const catalogItemExcludedModifierRelations = relations(
  catalogItemExcludedModifier,
  ({ one }) => ({
    catalogItem: one(catalogItem, {
      fields: [catalogItemExcludedModifier.catalogItemId],
      references: [catalogItem.id],
    }),
    catalogModifier: one(catalogModifier, {
      fields: [catalogItemExcludedModifier.catalogModifierId],
      references: [catalogModifier.id],
    }),
  }),
);

export const catalogMediaRelations = relations(catalogMedia, ({ one }) => ({
  catalogItem: one(catalogItem, {
    fields: [catalogMedia.catalogItemId],
    references: [catalogItem.id],
  }),
  catalogModifier: one(catalogModifier, {
    fields: [catalogMedia.catalogModifierId],
    references: [catalogModifier.id],
  }),
}));

export const catalogModifierRuleRelations = relations(
  catalogModifierRule,
  ({ one }) => ({
    catalogModifier: one(catalogModifier, {
      fields: [catalogModifierRule.catalogModifierId],
      references: [catalogModifier.id],
      relationName: 'catalogModifierRules',
    }),
    otherCatalogModifier: one(catalogModifier, {
      fields: [catalogModifierRule.otherCatalogModifierId],
      references: [catalogModifier.id],
    }),
  }),
);
