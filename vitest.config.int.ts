import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { defineConfig } from 'vitest/config';

const env = parse(readFileSync('.env.example'));

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.int-spec.ts'],
    // one database for all files, so files run one after another
    fileParallelism: false,
    env: {
      ...env,
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? env.TEST_DATABASE_URL,
      // Redis database 15, away from the app's database 0
      REDIS_DB: '15',
    },
  },
});
