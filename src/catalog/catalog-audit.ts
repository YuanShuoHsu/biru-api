import type { AuditTarget } from '../common/decorators/audit.decorator.js';

type CatalogIdSource<Param extends string> =
  { response: true } | { param: Param };

const catalogItemAudit = (
  idSource: CatalogIdSource<'catalogItemId'>,
): AuditTarget[] => [
  { resource: 'catalogItem', idSource },
  ...(
    [
      'catalogItemModifierGroup',
      'catalogItemExcludedModifier',
      'catalogItemAddOn',
      'catalogMedia',
    ] as const
  ).map((table): AuditTarget => ({
    resource: 'catalogItem',
    idSource: { column: 'catalogItemId', ...idSource },
    via: { table, ownerColumn: 'catalogItemId' },
  })),
];

const catalogModifierAudit = (
  idSource: CatalogIdSource<'catalogModifierId'>,
): AuditTarget[] => [
  { resource: 'catalogModifier', idSource },
  {
    resource: 'catalogModifier',
    idSource: { column: 'catalogModifierId', ...idSource },
    via: { table: 'catalogModifierRule', ownerColumn: 'catalogModifierId' },
  },
  {
    resource: 'catalogModifier',
    idSource: { column: 'catalogModifierId', ...idSource },
    via: { table: 'catalogMedia', ownerColumn: 'catalogModifierId' },
  },
];

const catalogItemComboGroupAudit = (
  idSource: CatalogIdSource<'catalogItemComboGroupId'>,
): AuditTarget[] => [
  { resource: 'catalogItemComboGroup', idSource },
  {
    resource: 'catalogItemComboGroup',
    idSource: { column: 'catalogItemComboGroupId', ...idSource },
    via: {
      table: 'catalogItemComboChoice',
      ownerColumn: 'catalogItemComboGroupId',
    },
  },
];

export const CREATED_CATALOG_ITEM_AUDIT = catalogItemAudit({ response: true });
export const CATALOG_ITEM_AUDIT = catalogItemAudit({ param: 'catalogItemId' });
export const CREATED_CATALOG_ITEM_COMBO_GROUP_AUDIT =
  catalogItemComboGroupAudit({ response: true });
export const CATALOG_ITEM_COMBO_GROUP_AUDIT = catalogItemComboGroupAudit({
  param: 'catalogItemComboGroupId',
});
export const CREATED_CATALOG_MODIFIER_AUDIT = catalogModifierAudit({
  response: true,
});
export const CATALOG_MODIFIER_AUDIT = catalogModifierAudit({
  param: 'catalogModifierId',
});
