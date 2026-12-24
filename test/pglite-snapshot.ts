import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    pgliteSnapshot: string;
  }
}

// https://vitest.dev/config/globalsetup
// https://pglite.dev/docs/api#dumpdatadir
// 所有 migration 只在這裡套用一次，每個測試檔載入結果，不用各自從頭套用
export default async (project: TestProject) => {
  const client = new PGlite({ extensions: { btree_gist } });
  await migrate(drizzle(client), { migrationsFolder: './drizzle' });
  const dump = await client.dumpDataDir('none');
  await client.close();

  const folder = mkdtempSync(join(tmpdir(), 'pglite-'));
  const file = join(folder, 'snapshot.tar');
  writeFileSync(file, Buffer.from(await dump.arrayBuffer()));
  project.provide('pgliteSnapshot', file);

  return () => rmSync(folder, { recursive: true });
};
