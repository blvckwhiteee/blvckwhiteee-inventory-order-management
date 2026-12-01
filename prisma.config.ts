import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma v7 no longer reads .env automatically; real env variables take precedence.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Seed runs the compiled script; `npm run db:seed` builds it first.
  migrations: { path: 'prisma/migrations', seed: 'node dist/src/db/seed.js' },
  datasource: { url: process.env.DATABASE_URL },
});
