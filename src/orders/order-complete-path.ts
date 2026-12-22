import type { OrderMode } from '../db/schema/orders.js';

import { orderAccessToken } from './order-access-token.js';
import { ORDER_PAGE_MODES } from './order-page-modes.js';

export const orderCompletePath = ({
  mode,
  orderId,
  organizationSlug,
}: {
  mode: OrderMode;
  orderId: string;
  organizationSlug: string;
}): string => {
  const search = new URLSearchParams({
    orderId,
    accessToken: orderAccessToken(orderId),
  });

  return `/order/${ORDER_PAGE_MODES[mode]}/${encodeURIComponent(organizationSlug)}/complete?${search}`;
};
