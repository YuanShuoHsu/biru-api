export const CURRENCY_REGEX = /^[A-Z]{3}$/;

// 綠界全方位金流只收新台幣：https://developers.ecpay.com.tw/?p=2862
export const SUPPORTED_CURRENCIES = ['TWD'] as const;

export const isSupportedCurrency = (value: unknown): boolean =>
  SUPPORTED_CURRENCIES.some((currency) => currency === value);
