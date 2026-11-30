import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma v7 no longer reads .env automatically; real env variables take precedence.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
});
