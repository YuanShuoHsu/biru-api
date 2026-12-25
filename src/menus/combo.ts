import type {
  CatalogItemComboChoice,
  CatalogItemComboGroup,
} from '../db/schema/catalog.js';

// 單點價不含促銷：套餐價已是品項層級的優惠
export const comboSurcharge = (
  { priceAdjustment }: Pick<CatalogItemComboChoice, 'priceAdjustment'>,
  { includedPrice }: Pick<CatalogItemComboGroup, 'includedPrice'>,
  listPrice: string | null,
): string => {
  if (priceAdjustment !== null) return Number(priceAdjustment).toFixed(2);
  if (includedPrice === null) return '0.00';
  return Math.max(0, Number(listPrice) - Number(includedPrice)).toFixed(2);
};

export const comboChoiceOf = <
  Choice extends Pick<
    CatalogItemComboChoice,
    'choiceCatalogItemId' | 'choiceCatalogSectionId'
  >,
>(
  choices: Choice[],
  {
    catalogItemId,
    catalogSectionId,
  }: { catalogItemId: string; catalogSectionId: string | null },
): Choice | undefined =>
  choices.find((choice) => choice.choiceCatalogItemId === catalogItemId) ??
  choices.find(
    (choice) =>
      !!catalogSectionId && choice.choiceCatalogSectionId === catalogSectionId,
  );

type PricedComboGroup<Choice> = {
  minSelectionCount: number;
  menuItems: Choice[];
};

export const cheapestComboSurcharge = <Choice extends { surcharge: string }>(
  groups: PricedComboGroup<Choice>[],
  isSelectable: (choice: Choice) => boolean = () => true,
): number | null => {
  let total = 0;
  for (const { minSelectionCount, menuItems } of groups) {
    const surcharges = menuItems
      .filter(isSelectable)
      .map(({ surcharge }) => Number(surcharge))
      .sort((a, b) => a - b)
      .slice(0, minSelectionCount);
    if (surcharges.length < minSelectionCount) return null;
    total = surcharges.reduce((sum, surcharge) => sum + surcharge, total);
  }
  return total;
};
