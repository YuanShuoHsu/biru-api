import { pgEnum } from 'drizzle-orm/pg-core';

export const gendersEnum = pgEnum('genders', ['female', 'male', 'other']);
export type Gender = (typeof gendersEnum.enumValues)[number];

export const languagesEnum = pgEnum('languages', [
  'en',
  'ja',
  'ko',
  'zh-CN',
  'zh-TW',
]);
export type Language = (typeof languagesEnum.enumValues)[number];

export const cancelReasonEnum = pgEnum('cancel_reason', ['storeClosed']);
export type CancelReason = (typeof cancelReasonEnum.enumValues)[number];

// https://schema.org/RestrictedDiet
export const restrictedDietEnum = pgEnum('restricted_diet', [
  'DiabeticDiet',
  'GlutenFreeDiet',
  'HalalDiet',
  'HinduDiet',
  'KosherDiet',
  'LowCalorieDiet',
  'LowFatDiet',
  'LowLactoseDiet',
  'LowSaltDiet',
  'VeganDiet',
  'VegetarianDiet',
]);
export type RestrictedDiet = (typeof restrictedDietEnum.enumValues)[number];

export const servingTemperatureEnum = pgEnum('serving_temperature', [
  'Iced',
  'Hot',
]);
export type ServingTemperature =
  (typeof servingTemperatureEnum.enumValues)[number];

export const servingTemperatureLevelEnum = pgEnum('serving_temperature_level', [
  'RegularIce',
  'LessIce',
  'LightIce',
  'NoIce',
  'Warm',
  'Hot',
]);
export type ServingTemperatureLevel =
  (typeof servingTemperatureLevelEnum.enumValues)[number];

export const cupSizeEnum = pgEnum('cup_size', ['12oz', '16oz']);
export type CupSize = (typeof cupSizeEnum.enumValues)[number];

export const cupSealEnum = pgEnum('cup_seal', ['lid', 'film']);
export type CupSeal = (typeof cupSealEnum.enumValues)[number];

export const staffBenefitEnum = pgEnum('staff_benefit', ['meal', 'drink']);
export type StaffBenefit = (typeof staffBenefitEnum.enumValues)[number];

// https://www.fda.gov.tw/TC/PromotionalContent.aspx?id=491
export const allergenEnum = pgEnum('allergen', [
  'Crustacean',
  'Mango',
  'Peanut',
  'Milk',
  'Egg',
  'TreeNut',
  'Sesame',
  'Gluten',
  'Soybean',
  'Fish',
  'Sulfite',
]);
export type Allergen = (typeof allergenEnum.enumValues)[number];

export const sweetnessEnum = pgEnum('sweetness', [
  'NotApplicable',
  'Fixed',
  'Adjustable',
]);
export type Sweetness = (typeof sweetnessEnum.enumValues)[number];

export const sweetnessLevelEnum = pgEnum('sweetness_level', [
  'FullSugar',
  'LessSugar',
  'HalfSugar',
  'LightSugar',
  'MinimalSugar',
  'NoSugar',
]);
export type SweetnessLevel = (typeof sweetnessLevelEnum.enumValues)[number];

export const spiceLevelEnum = pgEnum('spice_level', [
  'NotSpicy',
  'MildSpicy',
  'LittleSpicy',
  'MediumSpicy',
  'ExtraSpicy',
]);
export type SpiceLevel = (typeof spiceLevelEnum.enumValues)[number];

export const DEFAULT_GENDER: Gender = 'other';
export const DEFAULT_LANGUAGE: Language = 'zh-TW';

export type LocalizedText = Partial<Record<Language, string>>;
