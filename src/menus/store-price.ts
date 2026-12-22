import { platformDateString } from '../common/constants/timezone.js';
import type { PriceSpecification } from '../db/schema/menus.js';

// 店面判斷促銷是否進行中用同一個格式，改這裡要一起改
const PROMO_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/;

const platformDateOf = (value: string): string | null => {
  if (!PROMO_DATE_PATTERN.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : platformDateString(date);
};

export const activePromoPrice = (
  priceSpecification: PriceSpecification | null | undefined,
  at: Date,
): string | null => {
  if (!priceSpecification) return null;

  const { price, validFrom, validThrough } = priceSpecification;
  const today = platformDateString(at);

  if (validFrom) {
    const firstDay = platformDateOf(validFrom);
    if (!firstDay || today < firstDay) return null;
  }
  if (validThrough) {
    const lastDay = platformDateOf(validThrough);
    if (!lastDay || today > lastDay) return null;
  }

  return price || null;
};

type PricedRow = {
  price?: string | null;
  suggestedPrice?: string | null;
  priceSpecification: PriceSpecification | null;
};

export const listPrice = (
  offerRow: Pick<PricedRow, 'price'> | undefined,
  catalogRow: Pick<PricedRow, 'suggestedPrice'> | undefined,
): string | null => offerRow?.price ?? catalogRow?.suggestedPrice ?? null;

// 門市價格沒填時退回品牌建議價；促銷價各自優先於同一層的原價
export const storePrice = (
  offerRow: PricedRow | undefined,
  catalogRow: PricedRow | undefined,
  at: Date,
): string | null =>
  activePromoPrice(offerRow?.priceSpecification, at) ??
  offerRow?.price ??
  activePromoPrice(catalogRow?.priceSpecification, at) ??
  catalogRow?.suggestedPrice ??
  null;
