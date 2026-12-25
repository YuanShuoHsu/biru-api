import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

import { databaseUrl } from './src/db/database-url.js';

export default defineConfig({
  out: './drizzle',
  schema: './src/db/schema',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl()!,
  },
});
