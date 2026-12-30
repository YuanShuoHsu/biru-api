// 門市價格沒填時退回品牌建議價
export const storePrice = (
  offerRow: { price: string | null } | undefined,
  catalogRow: { suggestedPrice: string | null } | undefined,
): string | null => offerRow?.price ?? catalogRow?.suggestedPrice ?? null;
