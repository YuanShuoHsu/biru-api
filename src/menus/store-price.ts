export const listPrice = (
  offerRow: { price?: string | null } | undefined,
  catalogRow: { suggestedPrice?: string | null } | undefined,
): string | null => offerRow?.price ?? catalogRow?.suggestedPrice ?? null;
