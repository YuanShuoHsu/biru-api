import type { OrderMode } from '../db/schema/orders.js';

import { orderAccessToken } from './order-access-token.js';
import { ORDER_PAGE_MODES } from './order-page-modes.js';

export const orderCompletePath = ({
  mode,
  orderId,
  organizationSlug,
  prepaidPlanId,
}: {
  mode: OrderMode;
  orderId: string;
  organizationSlug: string;
  prepaidPlanId?: string | null;
}): string => {
  const search = new URLSearchParams({
    orderId,
    accessToken: orderAccessToken(orderId),
  });

  if (prepaidPlanId) {
    search.set('seller', organizationSlug);
    return `/prepaid/complete?${search}`;
  }

  return `/order/${ORDER_PAGE_MODES[mode]}/${encodeURIComponent(organizationSlug)}/complete?${search}`;
};
