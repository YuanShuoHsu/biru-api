import type { CatalogModifierRuleKind } from '../db/schema/catalog.js';

export type ModifierRules = Map<
  string,
  { requires: Set<string>; excludes: Set<string> }
>;

export const toModifierRules = (
  rows: {
    catalogModifierId: string;
    otherCatalogModifierId: string;
    kind: CatalogModifierRuleKind;
  }[],
): ModifierRules => {
  const modifierRules: ModifierRules = new Map();
  const rulesOf = (catalogModifierId: string) => {
    const rules = modifierRules.get(catalogModifierId) ?? {
      requires: new Set<string>(),
      excludes: new Set<string>(),
    };
    modifierRules.set(catalogModifierId, rules);
    return rules;
  };
  for (const { catalogModifierId, otherCatalogModifierId, kind } of rows) {
    rulesOf(catalogModifierId)[kind].add(otherCatalogModifierId);
    if (kind === 'excludes')
      rulesOf(otherCatalogModifierId).excludes.add(catalogModifierId);
  }

  return modifierRules;
};
