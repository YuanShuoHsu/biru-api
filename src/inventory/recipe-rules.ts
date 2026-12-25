import { COMPATIBLE_UNIT_CODES } from '../common/constants/units.js';
import type { Recipe, UnitCode } from '../db/schema/inventory.js';

import type { UpdateRecipeDto } from './dto/create-recipe.dto.js';
import type { InventoryErrorCode } from './inventory-errors.js';

export const isRecipeYieldUnpaired = ({
  recipeYieldQuantity,
  recipeYieldUnitCode,
}: UpdateRecipeDto) =>
  (recipeYieldQuantity == null) !== (recipeYieldUnitCode == null);

export const sourceRecipeErrorCode = (
  {
    menuItemId,
    modifierId,
    recipeYieldQuantity,
    recipeYieldUnitCode,
  }: Pick<
    Recipe,
    'menuItemId' | 'modifierId' | 'recipeYieldQuantity' | 'recipeYieldUnitCode'
  >,
  unitCode: UnitCode,
): InventoryErrorCode | null => {
  if (recipeYieldQuantity == null || !recipeYieldUnitCode)
    return 'sourceRecipeYieldMissing';
  if (!COMPATIBLE_UNIT_CODES[unitCode].includes(recipeYieldUnitCode))
    return 'sourceRecipeUnitIncompatible';
  if (menuItemId) return 'sourceRecipeHasMenuItem';

  return modifierId ? 'sourceRecipeHasModifier' : null;
};

export const sourceRecipeUpdateErrorCode = (
  sourcedUnitCodes: UnitCode[],
  {
    menuItemId,
    modifierId,
    recipeYieldQuantity,
    recipeYieldUnitCode,
  }: UpdateRecipeDto,
): InventoryErrorCode | null => {
  if (!sourcedUnitCodes.length) return null;
  if (menuItemId) return 'sourceRecipeHasMenuItem';
  if (modifierId) return 'sourceRecipeHasModifier';
  if (recipeYieldQuantity === null || recipeYieldUnitCode === null)
    return 'sourceRecipeYieldMissing';

  return recipeYieldUnitCode &&
    sourcedUnitCodes.some(
      (unitCode) =>
        !COMPATIBLE_UNIT_CODES[unitCode].includes(recipeYieldUnitCode),
    )
    ? 'sourceRecipeUnitIncompatible'
    : null;
};
