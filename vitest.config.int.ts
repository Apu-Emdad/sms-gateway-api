import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { defineConfig } from 'vitest/config';

const env = parse(readFileSync('.env.example'));

/**
 * Integration tests: the whole app against a real Postgres test database.
 * The tests empty its tables, so it must never be the development database.
 * TEST_DATABASE_URL from the shell (CI) wins over the one in .env.example.
 * The worker tests also use Redis, in its database 15.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.int-spec.ts'],
    // One database for all files, so files run one after another
    fileParallelism: false,
    env: {
      ...env,
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? env.TEST_DATABASE_URL,
      // Redis database 15, away from the app's database 0
      REDIS_DB: '15',
    },
  },
});
