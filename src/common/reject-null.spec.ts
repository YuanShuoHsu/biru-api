import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CancelAttendanceShiftDto } from '../attendance/dto/create-attendance-shifts.dto.js';
import { CreateCatalogItemDto } from '../catalog/dto/create-catalog-item.dto.js';
import { CreateCatalogModifierGroupDto } from '../catalog/dto/create-catalog-modifier-group.dto.js';
import { UpdateCatalogItemDto } from '../catalog/dto/update-catalog-item.dto.js';
import { UpdateCatalogModifierGroupDto } from '../catalog/dto/update-catalog-modifier-group.dto.js';
import { UpdateCatalogModifierDto } from '../catalog/dto/update-catalog-modifier.dto.js';
import { UpdateCatalogSectionDto } from '../catalog/dto/update-catalog-section.dto.js';
import {
  CreateCouponDto,
  UpdateCouponDto,
} from '../coupons/dto/create-coupon.dto.js';
import { UpdateIngredientDto } from '../inventory/dto/create-ingredient.dto.js';
import {
  CreateRecipeDto,
  CreateRecipeIngredientDto,
  UpdateRecipeDto,
  UpdateRecipeIngredientDto,
} from '../inventory/dto/create-recipe.dto.js';
import {
  CreateSupplierDto,
  UpdateSupplierDto,
} from '../inventory/dto/create-supplier.dto.js';
import { CreateOfferDto } from '../menus/dto/create-offer.dto.js';
import {
  CreateMenuItemListingDto,
  UpdateCatalogModifierSettingsDto,
} from '../menus/dto/store-listing.dto.js';
import { UpdateMenuDto } from '../menus/dto/update-menu.dto.js';
import { UpdateOfferDto } from '../menus/dto/update-offer.dto.js';
import { PayrollReviewDto } from '../payroll/dto/payroll-review.dto.js';
import {
  CreatePromotionDto,
  UpdatePromotionDto,
} from '../promotions/dto/create-promotion.dto.js';
import {
  AiConfigDto,
  DcaConfigDto,
  FuturesGridConfigDto,
  FuturesGridOperationDto,
  FuturesGridStopDto,
  GridConfigDto,
  GridOperationDto,
  IndicatorConditionDto,
  IndicatorConfigDto,
  ResumeAiBacktestDto,
  SignalBotConfigDto,
  StopQuantBotDto,
  WebhookSignalDto,
} from '../quant/dto/quant-bot.dto.js';
import { PreviewFuturesOrderDto } from '../quant/dto/quant-futures.dto.js';

type Dto = new () => object;

const errorFields = async (dto: Dto, body: object) =>
  (await validate(plainToInstance(dto, body))).map(({ property }) => property);

const notNullable: [Dto, string][] = [
  [CancelAttendanceShiftDto, 'reason'],
  [PayrollReviewDto, 'reason'],
  [PayrollReviewDto, 'acknowledgedViolations'],
  [UpdateMenuDto, 'name'],
  [UpdateCatalogSectionDto, 'name'],
  [UpdateOfferDto, 'price'],
  [CreateOfferDto, 'availability'],
  [CreateCatalogModifierGroupDto, 'minSelectionCount'],
  [UpdateCatalogModifierGroupDto, 'displayName'],
  [UpdateCatalogModifierGroupDto, 'minSelectionCount'],
  [UpdateCatalogModifierSettingsDto, 'availableModes'],
  [CreateMenuItemListingDto, 'availableModes'],
  [UpdateCatalogModifierDto, 'displayName'],
  [UpdateIngredientDto, 'name'],
  [UpdateIngredientDto, 'unitCode'],
  [UpdateIngredientDto, 'price'],
  [UpdateIngredientDto, 'eligibleQuantity'],
  [UpdateIngredientDto, 'eligibleQuantityUnitCode'],
  [UpdateSupplierDto, 'name'],
  [CreateSupplierDto, 'uniformInvoice'],
  [UpdateSupplierDto, 'uniformInvoice'],
  [CreateCatalogItemDto, 'discontinued'],
  [UpdateCatalogItemDto, 'discontinued'],
  [UpdateRecipeDto, 'name'],
  [CreateRecipeDto, 'recipeYield'],
  [UpdateRecipeDto, 'recipeYield'],
  [CreateRecipeIngredientDto, 'sortOrder'],
  [UpdateRecipeIngredientDto, 'ingredientId'],
  [UpdateRecipeIngredientDto, 'requiredQuantity'],
  [UpdateRecipeIngredientDto, 'sortOrder'],
  [UpdateCouponDto, 'code'],
  [UpdateCouponDto, 'discountType'],
  [CreateCouponDto, 'discountCurrency'],
  [CreateCouponDto, 'isActive'],
  [CreateCouponDto, 'isClaimable'],
  [CreateCouponDto, 'isPublic'],
  [CreateCouponDto, 'newCustomerOnly'],
  [CreateCouponDto, 'scope'],
  [CreateCouponDto, 'menuItemIds'],
  [CreateCouponDto, 'menuSectionIds'],
  [UpdateCouponDto, 'isActive'],
  [UpdateCouponDto, 'scope'],
  [UpdatePromotionDto, 'name'],
  [UpdatePromotionDto, 'discountValue'],
  [CreatePromotionDto, 'catalogItemIds'],
  [CreatePromotionDto, 'isMemberOnly'],
  [CreatePromotionDto, 'isActive'],
  [PreviewFuturesOrderDto, 'price'],
  [FuturesGridStopDto, 'limitPrice'],
  [GridConfigDto, 'slippage'],
  [FuturesGridConfigDto, 'extraMargin'],
  [FuturesGridConfigDto, 'lossStopHigh'],
  [FuturesGridConfigDto, 'lossStopLimitHigh'],
  [FuturesGridConfigDto, 'slippage'],
  [SignalBotConfigDto, 'takeProfit'],
  [SignalBotConfigDto, 'stopLoss'],
  [DcaConfigDto, 'stopLoss'],
  [IndicatorConditionDto, 'period'],
  [IndicatorConditionDto, 'fast'],
  [IndicatorConditionDto, 'slow'],
  [IndicatorConditionDto, 'operator'],
  [IndicatorConditionDto, 'value'],
  [IndicatorConditionDto, 'direction'],
  [IndicatorConditionDto, 'stdDev'],
  [IndicatorConditionDto, 'band'],
  [IndicatorConfigDto, 'takeProfit'],
  [IndicatorConfigDto, 'stopLoss'],
  [AiConfigDto, 'takeProfit'],
  [AiConfigDto, 'stopLoss'],
  [StopQuantBotDto, 'closeModel'],
  [WebhookSignalDto, 'amount'],
  [GridOperationDto, 'top'],
  [GridOperationDto, 'bottom'],
  [GridOperationDto, 'row'],
  [ResumeAiBacktestDto, 'monthlyCostLimit'],
];

describe('不能存成 null 的欄位', () => {
  it.each(notNullable)('%o 的 %s 送 null 時擋下', async (dto, field) => {
    expect(await errorFields(dto, { [field]: null })).toContain(field);
  });

  it.each(notNullable)('%o 的 %s 不傳時不檢查', async (dto, field) => {
    expect(await errorFields(dto, {})).not.toContain(field);
  });
});

const clearable: [Dto, string][] = [
  [UpdateMenuDto, 'description'],
  [UpdateMenuDto, 'image'],
  [UpdateCatalogSectionDto, 'parentCatalogSectionId'],
  [UpdateOfferDto, 'availableHours'],
  [UpdateCatalogModifierGroupDto, 'maxSelectionCount'],
  [UpdateCatalogModifierDto, 'priceAdjustment'],
  [UpdateIngredientDto, 'supplierId'],
  [UpdateIngredientDto, 'note'],
  [UpdateSupplierDto, 'telephone'],
  [UpdateRecipeDto, 'menuItemId'],
  [UpdateCouponDto, 'applicableOrganizationIds'],
  [UpdateCouponDto, 'issueTrigger'],
  [UpdateCouponDto, 'validThrough'],
  [UpdatePromotionDto, 'applicableOrganizationIds'],
  [UpdatePromotionDto, 'availableHours'],
  [UpdatePromotionDto, 'validThrough'],
  [FuturesGridOperationDto, 'lossStop'],
  [FuturesGridOperationDto, 'profitStop'],
];

describe('null 代表清除的欄位', () => {
  it.each(clearable)('%o 的 %s 仍可送 null', async (dto, field) => {
    expect(await errorFields(dto, { [field]: null })).not.toContain(field);
  });
});
