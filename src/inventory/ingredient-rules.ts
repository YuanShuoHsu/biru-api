import type { Ingredient } from '../db/schema/inventory.js';

import { LABEL_FIELDS, PURCHASED_FIELDS } from './dto/create-ingredient.dto.js';
import type { InventoryErrorCode } from './inventory-errors.js';

type LabelField = (typeof LABEL_FIELDS)[number];

type PurchasedOnlyField =
  | LabelField
  | (typeof PURCHASED_FIELDS)[number]
  | 'openedShelfLifeDays'
  | 'shelfLifeDays';

type PurchasedOnlyFields = Partial<Pick<Ingredient, PurchasedOnlyField>>;

const labelFieldsSet = (fields: PurchasedOnlyFields) =>
  LABEL_FIELDS.filter((field) => {
    const value = fields[field];

    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });

export const sourcedIngredientFieldErrors = (
  fields: PurchasedOnlyFields,
): { code: InventoryErrorCode; field: PurchasedOnlyField }[] => [
  ...PURCHASED_FIELDS.filter((field) => fields[field] != null).map((field) => ({
    code: 'purchaseFieldsOnSourcedIngredient' as const,
    field,
  })),
  ...(fields.shelfLifeDays != null
    ? [
        {
          code: 'shelfLifeDaysOnSourcedIngredient' as const,
          field: 'shelfLifeDays' as const,
        },
      ]
    : []),
  ...(fields.openedShelfLifeDays != null
    ? [
        {
          code: 'openedShelfLifeDaysOnSourcedIngredient' as const,
          field: 'openedShelfLifeDays' as const,
        },
      ]
    : []),
  ...labelFieldsSet(fields).map((field) => ({
    code: 'labelsOnSourcedIngredient' as const,
    field,
  })),
];

export const pieceErrorCode = ({
  pieceUnitText,
  pieceWeight,
  unitCode,
}: Partial<
  Pick<Ingredient, 'pieceUnitText' | 'pieceWeight' | 'unitCode'>
>): InventoryErrorCode | null => {
  if ((pieceWeight == null) !== (pieceUnitText == null)) return 'pieceUnpaired';

  return pieceWeight != null && unitCode !== 'GRM' ? 'pieceUnitNotGram' : null;
};
