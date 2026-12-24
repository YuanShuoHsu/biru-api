import type { Ingredient } from '../db/schema/inventory.js';

import type { ApproximatePiecesDto } from './dto/recipe-response.dto.js';

export const approximatePiecesOf = (
  requiredQuantity: string,
  {
    pieceUnitText,
    pieceWeight,
  }: Pick<Ingredient, 'pieceUnitText' | 'pieceWeight'>,
): ApproximatePiecesDto | null => {
  const quantity = Number(requiredQuantity);

  return pieceWeight && pieceUnitText && quantity > 0
    ? {
        count: Math.max(1, Math.round(quantity / Number(pieceWeight))),
        unitText: pieceUnitText,
      }
    : null;
};
