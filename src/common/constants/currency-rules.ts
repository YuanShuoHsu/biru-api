import {
  isSupportedCurrency,
  type SupportedCurrency,
} from '../utils/currency.js';

interface CurrencyRules {
  // 每筆訂單每滿多少元得 1 點
  amountPerPoint: number;
  memberTierRenewalDiscount: number;
  // 非 owner 每日補扣點換算成金額的上限
  ownerOnlyAdjustmentAmount: number;
}

const CURRENCY_RULES: Record<SupportedCurrency, CurrencyRules> = {
  TWD: {
    amountPerPoint: 50,
    memberTierRenewalDiscount: 50,
    ownerOnlyAdjustmentAmount: 3000,
  },
};

// 不屬於單一門市的金額：會員等級、全品牌消費榜、合作分潤
export const BRAND_CURRENCY: SupportedCurrency = 'TWD';
export const BRAND_CURRENCY_RULES = CURRENCY_RULES[BRAND_CURRENCY];

export const currencyRulesOf = (currency: string): CurrencyRules => {
  if (!isSupportedCurrency(currency))
    throw new Error(`沒有設定 ${currency} 的金額規則`);

  return CURRENCY_RULES[currency];
};
