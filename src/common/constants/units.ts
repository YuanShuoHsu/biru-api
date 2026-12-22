import type { UnitCode } from '../../db/schema/inventory.js';

export const UNIT_FACTORS: Record<UnitCode, number> = {
  GRM: 1,
  KGM: 1000,
  LTR: 1000,
  MLT: 1,
  H87: 1,
};

// 既有食材可能仍以 MLT 為基準單位，讀取端不能假設只有這兩種
export const BASE_UNIT_CODES = ['GRM', 'H87'] as const;
export type BaseUnitCode = (typeof BASE_UNIT_CODES)[number];

export const COMPATIBLE_UNIT_CODES: Record<UnitCode, UnitCode[]> = {
  GRM: ['GRM', 'KGM'],
  KGM: ['GRM', 'KGM'],
  LTR: ['LTR', 'MLT'],
  MLT: ['LTR', 'MLT'],
  H87: ['H87'],
};
