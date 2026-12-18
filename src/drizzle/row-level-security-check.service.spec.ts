import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

import type { DrizzleDB } from './drizzle.module.js';
import { RowLevelSecurityCheckService } from './row-level-security-check.service.js';

describe('RowLevelSecurityCheckService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: RowLevelSecurityCheckService;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new RowLevelSecurityCheckService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('套用所有 migration 後，public 的每張資料表都開了 RLS', async () => {
    await service.onApplicationBootstrap();

    expect(warn).not.toHaveBeenCalled();
  });

  it('列出 public 中沒開 RLS 的資料表', async () => {
    await db.execute(sql`CREATE TABLE rls_check_missing (id text)`);

    try {
      await service.onApplicationBootstrap();
    } finally {
      await db.execute(sql`DROP TABLE rls_check_missing`);
    }

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('rls_check_missing'),
    );
  });
});
