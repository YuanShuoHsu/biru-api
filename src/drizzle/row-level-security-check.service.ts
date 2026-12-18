import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';

import { sql } from 'drizzle-orm';

import { DRIZZLE, type DrizzleDB } from './drizzle.module.js';

@Injectable()
export class RowLevelSecurityCheckService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RowLevelSecurityCheckService.name);

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async onApplicationBootstrap() {
    try {
      const { rows } = await this.db.execute<{ table: string }>(sql`
        SELECT tablename AS table
        FROM pg_tables
        WHERE schemaname = 'public' AND NOT rowsecurity
        ORDER BY tablename
      `);

      if (rows.length)
        this.logger.warn(
          `以下資料表沒開 Row Level Security，請在 schema 加上 .enableRLS()：${rows
            .map(({ table }) => table)
            .join(', ')}`,
        );
    } catch (error) {
      this.logger.error('檢查 Row Level Security 失敗', error);
    }
  }
}
