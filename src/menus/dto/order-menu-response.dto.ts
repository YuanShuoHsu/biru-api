import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { CatalogMediaResponseDto } from '../../catalog/dto/catalog-media.dto.js';
import {
  DrinkFactsDto,
  IngredientOriginsDto,
} from '../../catalog/dto/drink-facts.dto.js';
import {
  itemAvailabilityEnum,
  type ItemAvailability,
} from '../../db/schema/menus.js';
import {
  restrictedDietEnum,
  servingTemperatureEnum,
  servingTemperatureLevelEnum,
  spiceLevelEnum,
  sweetnessEnum,
  sweetnessLevelEnum,
  type RestrictedDiet,
  type ServingTemperature,
  type ServingTemperatureLevel,
  type SpiceLevel,
  type Sweetness,
  type SweetnessLevel,
} from '../../db/schema/enums.js';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';

import { CAFFEINE_LEVELS, type CaffeineLevel } from '../caffeine-level.js';

import {
  EligibleQuantityDto,
  PriceSpecificationDto,
  QuantitativeValueDto,
} from './create-offer.dto.js';
import { MenuLabelsDto } from './menu-labels.dto.js';
import { NutritionInformationDto } from './nutrition-information.dto.js';

class OrderMenuPromotionResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: '依請求語系的促銷名稱' })
  name: string;

  @ApiProperty({
    description:
      '套用後每份的價格，不含客製與加購；一定低於 offer.price，但可能高於 priceSpecification 的價格',
  })
  price: string;

  @ApiProperty({ description: '只有登入的會員才套用' })
  isMemberOnly: boolean;

  @ApiProperty({
    description: '每週重複的時段，以下單時間判斷；null = 不限時段',
    nullable: true,
    type: String,
  })
  availableHours: string | null;

  @ApiProperty({ nullable: true, type: Date })
  validFrom: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  validThrough: Date | null;
}

class OrderMenuOfferResponseDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional()
  menuItemId: string | null;

  @ApiPropertyOptional()
  menuSectionId: string | null;

  @ApiPropertyOptional()
  price: string | null;

  @ApiProperty({ description: 'price 的幣別；來自店家設定' })
  priceCurrency: string;

  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  availability: ItemAvailability | null;

  @ApiPropertyOptional({ description: '可供應時段；null 代表全時段供應' })
  availableHours: string | null;

  @ApiPropertyOptional({ description: '預計準備時間（分鐘）' })
  deliveryLeadTimeMinutes: number | null;

  @ApiPropertyOptional({ type: QuantitativeValueDto })
  inventoryLevel: QuantitativeValueDto | null;

  @ApiPropertyOptional({
    description: '每日限量；null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  dailyLimit: number | null;

  @ApiPropertyOptional({
    type: EligibleQuantityDto,
    description: '限購；null 代表不限購',
    nullable: true,
  })
  eligibleQuantity: EligibleQuantityDto | null;

  @ApiPropertyOptional({ type: PriceSpecificationDto })
  priceSpecification: PriceSpecificationDto | null;

  @ApiProperty({
    description:
      '啟用中的自動促銷，含還沒開始、不在時段內與只限會員的；下單只套符合條件的最低價。作為套餐選項時不套用',
    type: [OrderMenuPromotionResponseDto],
  })
  promotions: OrderMenuPromotionResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class OrderMenuModifierResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  modifierGroupId: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description: '封面之後的圖片，依排列順序',
    type: [CatalogMediaResponseDto],
  })
  media: CatalogMediaResponseDto[];

  @ApiPropertyOptional({ description: '加價金額；null 代表不影響價格' })
  priceAdjustment: string | null;

  @ApiProperty({
    description:
      '選了這個自備杯選項時每杯折的金額，最多折到這杯 0 元；同一杯選了多個自備杯選項也只折一次。不是自備杯選項時為 null',
    nullable: true,
    type: Number,
  })
  ownCupDiscount: number | null;

  @ApiProperty({ description: 'priceAdjustment 的幣別；來自店家設定' })
  priceCurrency: string;

  @ApiPropertyOptional({
    enum: itemAvailabilityEnum.enumValues,
    enumName: 'ItemAvailability',
  })
  availability: ItemAvailability | null;

  @ApiPropertyOptional({ type: QuantitativeValueDto })
  inventoryLevel: QuantitativeValueDto | null;

  @ApiPropertyOptional({
    description: '每日限量；null 代表非每日限量',
    nullable: true,
    type: Number,
  })
  dailyLimit: number | null;

  @ApiPropertyOptional({
    type: EligibleQuantityDto,
    description: '限購；null 代表不限購',
    nullable: true,
  })
  eligibleQuantity: EligibleQuantityDto | null;

  @ApiProperty({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  availableModes: OrderMode[];

  @ApiProperty({
    description:
      '只在品項選了這些供應溫度時可選；null 代表不限，沒有供應溫度的品項一律可選',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
    nullable: true,
  })
  servingTemperatures: ServingTemperature[] | null;

  @ApiProperty({
    description:
      '這個品項上（不含被這個品項停用的）、要先選了其中任一個才能選這個選項的門市客製選項（modifier）id，對應 modifierGroups 內選項的 id；全都因品項選的溫度不可選時，這個選項也不可選',
    type: [String],
  })
  requiresModifierIds: string[];

  @ApiProperty({
    description:
      '設了需要先選的選項，但這個品項上一個都沒有（或都被這個品項停用），所以在這個品項不可選',
  })
  requiredModifiersMissing: boolean;

  @ApiProperty({
    description:
      '這個品項上、不能和這個選項一起選的門市客製選項（modifier）id，已含對方設定的反向條件',
    type: [String],
  })
  excludesModifierIds: string[];

  @ApiProperty({
    description: '這個選項代表的辣度；不是辣度選項時為 null',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  spiceLevel: SpiceLevel | null;

  @ApiProperty({
    type: MenuLabelsDto,
    description: '由這個選項的食譜推算；選了它時與品項的標示合併',
  })
  labels: MenuLabelsDto;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class OrderMenuModifierGroupResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({
    description:
      '最少選擇數量；>= 1 代表必選。群組內每個選項都因溫度不符、被這個品項停用、requiredModifiersMissing，或 requiresModifierIds 全因品項選的溫度不可選而不可選時不必選；互斥與還沒選到需要的選項不算',
  })
  minSelectionCount: number;

  @ApiPropertyOptional({ description: '最多選擇數量；null 為不限' })
  maxSelectionCount: number | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({ type: [OrderMenuModifierResponseDto] })
  modifiers: OrderMenuModifierResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class OrderMenuDrinkFactsResponseDto extends DrinkFactsDto {
  @ApiProperty({
    description:
      '咖啡因紅黃綠等級，依 caffeineMaxMg：100 毫克以下綠、101 到 200 黃、201 以上紅；0 或還沒填時為 null',
    enum: CAFFEINE_LEVELS,
    enumName: 'CaffeineLevel',
    nullable: true,
  })
  caffeineLevel: CaffeineLevel | null;
}

class OrderMenuOptionItemResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description: '封面之後的圖片，依排列順序',
    type: [CatalogMediaResponseDto],
  })
  media: CatalogMediaResponseDto[];

  @ApiProperty({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  availableModes: OrderMode[];

  @ApiProperty({
    description: '可供應的飲品溫度；空陣列代表不適用',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
  })
  servingTemperatures: ServingTemperature[];

  @ApiPropertyOptional({
    description: '推薦的溫度細項；未設定為 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  recommendedServingTemperatureLevel: ServingTemperatureLevel | null;

  @ApiProperty({
    description: '甜度：不適用、固定、可調',
    enum: sweetnessEnum.enumValues,
    enumName: 'Sweetness',
  })
  sweetness: Sweetness;

  @ApiPropertyOptional({
    description: '甜度固定時的等級；其他情況為 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  fixedSweetnessLevel: SweetnessLevel | null;

  @ApiPropertyOptional({
    description: '推薦的甜度；僅甜度可調時可能有值',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  recommendedSweetnessLevel: SweetnessLevel | null;

  @ApiProperty({
    description:
      '推薦的辣度，對應某個辣度選項的 spiceLevel；只在點餐時標示，不自動帶入',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  recommendedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '不能調辣度的辣味品項的辣度',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  fixedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '飲品各杯型的標示，依杯型由小到大；空陣列為沒有標示',
    type: [OrderMenuDrinkFactsResponseDto],
  })
  drinkFacts: OrderMenuDrinkFactsResponseDto[];

  @ApiProperty({
    description: '各杯型中最高的咖啡因等級',
    enum: CAFFEINE_LEVELS,
    enumName: 'CaffeineLevel',
    nullable: true,
  })
  caffeineLevel: CaffeineLevel | null;

  @ApiProperty({
    description: '茶、咖啡原料的原產地；不含茶和咖啡或還沒填時為 null',
    nullable: true,
    type: IngredientOriginsDto,
  })
  ingredientOrigins: IngredientOriginsDto | null;

  @ApiProperty({ type: MenuLabelsDto, description: '由品項的食譜推算' })
  labels: MenuLabelsDto;

  @ApiProperty({ type: [OrderMenuOfferResponseDto] })
  offers: OrderMenuOfferResponseDto[];

  @ApiProperty({ type: [OrderMenuModifierGroupResponseDto] })
  modifierGroups: OrderMenuModifierGroupResponseDto[];

  @ApiProperty({
    description:
      '在這個品項停用的門市客製選項（modifier）id，對應 modifierGroups 內選項的 id；選項仍會列出但不可選',
    type: [String],
  })
  excludedModifierIds: string[];
}

class OrderMenuAddOnItemResponseDto extends OrderMenuOptionItemResponseDto {
  @ApiProperty({
    description:
      '加購價；比單買（含進行中的促銷）便宜時才有值，null 代表照單買的價格計',
    type: String,
    nullable: true,
  })
  addOnPrice: string | null;
}

export class OrderMenuAddOnResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuItemId: string;

  @ApiPropertyOptional()
  addOnMenuItemId: string | null;

  @ApiPropertyOptional()
  addOnMenuSectionId: string | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({
    type: [OrderMenuAddOnItemResponseDto],
    description: '解析後的加購品項（指向品項為單筆；指向區塊為其所有品項）',
  })
  menuItems: OrderMenuAddOnItemResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class OrderMenuComboChoiceResponseDto extends OrderMenuOptionItemResponseDto {
  @ApiProperty({
    description:
      '選這個品項時套餐另加的金額，不含它自己客製選項的加價；offers 的售價只供對照，不另計',
  })
  surcharge: string;
}

export class OrderMenuComboGroupResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({
    description: '最少選擇數量；>= 1 代表必選。同一個品項在群組內只能選一次',
  })
  minSelectionCount: number;

  @ApiProperty()
  maxSelectionCount: number;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({
    type: [OrderMenuComboChoiceResponseDto],
    description:
      '可選的品項（以分類設定的已展開）；售完的仍會列出但不可選，是否可選另看點餐模式與供應時段',
  })
  menuItems: OrderMenuComboChoiceResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class ComboSurchargeByModeDto {
  @ApiProperty({ enum: orderModeEnum.enumValues, enumName: 'OrderMode' })
  mode: OrderMode;

  @ApiProperty()
  surcharge: string;
}

class OrderMenuItemResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuId: string;

  @ApiProperty({
    description: '品牌目錄品項 id，用來對應預購券能換的品項',
  })
  catalogItemId: string;

  @ApiPropertyOptional()
  menuSectionId: string | null;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional()
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description: '封面之後的圖片，依排列順序',
    type: [CatalogMediaResponseDto],
  })
  media: CatalogMediaResponseDto[];

  @ApiPropertyOptional({ enum: restrictedDietEnum.enumValues, isArray: true })
  suitableForDiet: RestrictedDiet[] | null;

  @ApiProperty({
    description: '可供應的飲品溫度；空陣列代表不適用',
    enum: servingTemperatureEnum.enumValues,
    enumName: 'ServingTemperature',
    isArray: true,
  })
  servingTemperatures: ServingTemperature[];

  @ApiPropertyOptional({
    description: '推薦的溫度細項；未設定為 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  recommendedServingTemperatureLevel: ServingTemperatureLevel | null;

  @ApiProperty({
    description: '甜度：不適用、固定、可調',
    enum: sweetnessEnum.enumValues,
    enumName: 'Sweetness',
  })
  sweetness: Sweetness;

  @ApiPropertyOptional({
    description: '甜度固定時的等級；其他情況為 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  fixedSweetnessLevel: SweetnessLevel | null;

  @ApiPropertyOptional({
    description: '推薦的甜度；僅甜度可調時可能有值',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  recommendedSweetnessLevel: SweetnessLevel | null;

  @ApiProperty({
    description:
      '推薦的辣度，對應某個辣度選項的 spiceLevel；只在點餐時標示，不自動帶入',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  recommendedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '不能調辣度的辣味品項的辣度',
    enum: spiceLevelEnum.enumValues,
    enumName: 'SpiceLevel',
    nullable: true,
  })
  fixedSpiceLevel: SpiceLevel | null;

  @ApiProperty({
    description: '可販售的點餐模式',
    enum: orderModeEnum.enumValues,
    enumName: 'OrderMode',
    isArray: true,
  })
  availableModes: OrderMode[];

  @ApiPropertyOptional({ type: NutritionInformationDto })
  nutrition: NutritionInformationDto | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({
    description:
      '近期售出數量（含被加購的次數）減去同期退款份數；退款多於售出時為負數',
  })
  sold: number;

  @ApiProperty({
    description: '飲品各杯型的標示，依杯型由小到大；空陣列為沒有標示',
    type: [OrderMenuDrinkFactsResponseDto],
  })
  drinkFacts: OrderMenuDrinkFactsResponseDto[];

  @ApiProperty({
    description: '各杯型中最高的咖啡因等級',
    enum: CAFFEINE_LEVELS,
    enumName: 'CaffeineLevel',
    nullable: true,
  })
  caffeineLevel: CaffeineLevel | null;

  @ApiProperty({
    description: '茶、咖啡原料的原產地；不含茶和咖啡或還沒填時為 null',
    nullable: true,
    type: IngredientOriginsDto,
  })
  ingredientOrigins: IngredientOriginsDto | null;

  @ApiProperty({ type: MenuLabelsDto, description: '由品項的食譜推算' })
  labels: MenuLabelsDto;

  @ApiProperty({ type: [OrderMenuOfferResponseDto] })
  offers: OrderMenuOfferResponseDto[];

  @ApiProperty({ type: [OrderMenuAddOnResponseDto] })
  addOns: OrderMenuAddOnResponseDto[];

  @ApiProperty({
    type: [OrderMenuComboGroupResponseDto],
    description:
      '套餐群組；有值的品項就是套餐。每種點餐模式都有必選群組的可選品項不足時，offers 的 availability 為 SoldOut',
  })
  comboGroups: OrderMenuComboGroupResponseDto[];

  @ApiProperty({
    description:
      '套餐各必選群組選最便宜的品項時的加價合計，加在售價或促銷價上就是起價；不是套餐，或必選群組列出的品項不足時為 null',
    type: String,
    nullable: true,
  })
  minComboSurcharge: string | null;

  @ApiProperty({
    type: [ComboSurchargeByModeDto],
    description:
      '同 minComboSurcharge，但只計入該點餐模式能點且未售完的品項；不列出選不齊必選群組的模式，不是套餐時為空陣列',
  })
  minComboSurchargesByMode: ComboSurchargeByModeDto[];

  @ApiProperty({ type: [OrderMenuModifierGroupResponseDto] })
  modifierGroups: OrderMenuModifierGroupResponseDto[];

  @ApiProperty({
    description:
      '在這個品項停用的門市客製選項（modifier）id，對應 modifierGroups 內選項的 id；選項仍會列出但不可選',
    type: [String],
  })
  excludedModifierIds: string[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class OrderMenuSectionResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuId: string;

  @ApiPropertyOptional()
  parentSectionId: string | null;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional()
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({ type: [OrderMenuItemResponseDto] })
  menuItems: OrderMenuItemResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class OrderMenuResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional()
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({ description: '店家定價幣別；整份菜單共用一個' })
  currency: string;

  @ApiProperty({ type: [OrderMenuSectionResponseDto] })
  sections: OrderMenuSectionResponseDto[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
