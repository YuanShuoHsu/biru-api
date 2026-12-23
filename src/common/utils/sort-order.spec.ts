import { describe, expect, it } from 'vitest';

import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { catalogSection } from '../../db/schema/index.js';
import { reorderSortOrders } from './sort-order.js';

describe('reorderSortOrders', () => {
  it('以 no key update 鎖住要重新排序的列，不擋其他交易取 key share', async () => {
    const calls: string[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              for: (strength: string) => {
                calls.push(`lock:${strength}`);
                return Promise.resolve([
                  { id: 'a', sortOrder: 0 },
                  { id: 'b', sortOrder: 1 },
                ]);
              },
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: { sortOrder: number }) => ({
          where: () => {
            calls.push(`update:${values.sortOrder}`);
            return Promise.resolve();
          },
        }),
      }),
    };
    const db = {
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    };

    await reorderSortOrders(db as unknown as DrizzleDB, catalogSection, [
      'b',
      'a',
    ]);

    expect(calls).toEqual(['lock:no key update', 'update:0', 'update:1']);
  });
});
