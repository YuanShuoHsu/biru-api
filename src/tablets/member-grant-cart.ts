import { createHash } from 'node:crypto';

import type { OrderMode } from '../db/schema/orders.js';
import type { CreateOrderItemDto } from '../orders/dto/create-order.dto.js';

export type MemberGrantCart = { items: CreateOrderItemDto[]; mode: OrderMode };

const sortKeys = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

export const memberGrantCartHash = ({ items, mode }: MemberGrantCart) =>
  createHash('sha256')
    .update(JSON.stringify({ items, mode }, sortKeys))
    .digest('hex');
