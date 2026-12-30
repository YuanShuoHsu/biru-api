export const CURRENCY_REGEX = /^[A-Z]{3}$/;

// 綠界全方位金流只收新台幣：https://developers.ecpay.com.tw/?p=2862
const SUPPORTED_CURRENCIES = ['TWD'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const isSupportedCurrency = (
  value: unknown,
): value is SupportedCurrency =>
  SUPPORTED_CURRENCIES.some((currency) => currency === value);
