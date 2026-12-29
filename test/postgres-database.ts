import { randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
  }
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

// https://vitest.dev/config/globalsetup
// 每次執行都另建一個資料庫，結束時刪掉，不動到既有的資料
export default async (project: TestProject) => {
  const url = process.env.TEST_POSTGRES_URL;
  if (!url) throw new Error('Missing environment variable: TEST_POSTGRES_URL');
  const target = new URL(url);
  if (!LOCAL_HOSTS.includes(target.hostname))
    throw new Error('TEST_POSTGRES_URL must point to a local PostgreSQL');

  const admin = new Pool({ connectionString: url });
  const name = `biru_test_${randomBytes(6).toString('hex')}`;
  await admin.query(`create database ${name}`);
  target.pathname = `/${name}`;

  const pool = new Pool({ connectionString: target.href });
  const db = drizzle({ client: pool });
  // enum 新增的值要先 commit 才能用，所以每個 migration 各自一個 transaction
  for (const { sql: statements } of readMigrationFiles({
    migrationsFolder: './drizzle',
  }))
    await db.transaction(async (tx) => {
      for (const statement of statements) await tx.execute(sql.raw(statement));
    });
  await pool.end();
  project.provide('postgresUrl', target.href);

  return async () => {
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  };
};
