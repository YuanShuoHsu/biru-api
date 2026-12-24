import { readFileSync } from 'node:fs';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { inject } from 'vitest';

// 已套用全部 migration 的資料庫，從 pglite-snapshot.ts 做好的快照載入。
// 之後再對 ./drizzle 跑 migrate 不會重套，只補上快照沒有的 migration
export const createPGlite = () =>
  new PGlite({
    extensions: { btree_gist },
    loadDataDir: new Blob([readFileSync(inject('pgliteSnapshot'))]),
  });

// 空的資料庫，給要從舊 schema 開始套用 migration 的測試
export const createEmptyPGlite = () =>
  new PGlite({ extensions: { btree_gist } });
