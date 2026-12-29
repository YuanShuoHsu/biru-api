import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { databaseUrl } from './database-url.js';
import * as schema from './schema/index.js';

const logger = new Logger('Database');

// https://node-postgres.com/apis/pool#new-pool
const pool = new Pool({
  connectionString: databaseUrl(),
  // 預設會無限期等待空出的連線
  connectionTimeoutMillis: 5000,
});

const logConnectionError = (error: Error) =>
  logger.error('資料庫連線中斷', error.stack);

// 沒有監聽 error 時，連線一中斷整個行程就會結束
// https://node-postgres.com/apis/pool#events
pool.on('error', logConnectionError);

// pool 的 error 只涵蓋閒置連線；借出中的連線（例如 transaction）要監聽 client 自己的 error
// https://node-postgres.com/apis/client#events
pool.on('acquire', (client) => client.on('error', logConnectionError));
pool.on('release', (_error, client) => client.off('error', logConnectionError));

export const db = drizzle({ client: pool, schema });
