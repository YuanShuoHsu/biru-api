import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    globalSetup: './test/postgres-database.ts',
    include: ['test/**/*.postgres-spec.ts'],
  },
});
