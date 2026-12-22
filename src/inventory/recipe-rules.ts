import { COMPATIBLE_UNIT_CODES } from '../common/constants/units.js';
import type { UnitCode } from '../db/schema/inventory.js';

import type { UpdateRecipeDto } from './dto/create-recipe.dto.js';
import type { InventoryErrorCode } from './inventory-errors.js';

export const isRecipeYieldUnpaired = ({
  recipeYieldQuantity,
  recipeYieldUnitCode,
}: UpdateRecipeDto) =>
  (recipeYieldQuantity == null) !== (recipeYieldUnitCode == null);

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
