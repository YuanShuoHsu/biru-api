import type { CatalogItemAddOn } from '../db/schema/catalog.js';

type AddOnTarget = Pick<
  CatalogItemAddOn,
  'addOnCatalogItemId' | 'addOnCatalogSectionId'
>;

type CatalogOption = {
  catalogItemId: string;
  catalogSectionId: string | null;
};

export const isAddOnTarget = (
  link: AddOnTarget,
  { catalogItemId, catalogSectionId }: CatalogOption,
): boolean =>
  link.addOnCatalogItemId
    ? link.addOnCatalogItemId === catalogItemId
    : !!catalogSectionId && link.addOnCatalogSectionId === catalogSectionId;

export const discountedAddOnPrice = (
  links: (AddOnTarget & Pick<CatalogItemAddOn, 'price'>)[],
  option: CatalogOption,
  regularPrice: string | null,
): string | null => {
  const addOnPrice = Math.min(
    ...links
      .filter((link) => isAddOnTarget(link, option))
      .flatMap(({ price }) => (price === null ? [] : [Number(price)])),
  );
  return regularPrice && addOnPrice < Number(regularPrice)
    ? addOnPrice.toFixed(2)
    : null;
};
