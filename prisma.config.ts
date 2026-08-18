import 'dotenv/config';
import process from 'node:process';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: env('DATABASE_URL'),
    // Needed by `prisma migrate dev` and `prisma migrate diff --from-migrations`
    // to replay migrations into a throwaway database. Optional: `migrate
    // deploy`, `generate` and `validate` all work without it.
    ...(process.env.SHADOW_DATABASE_URL
      ? { shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL }
      : {}),
  },
  migrations: {
    path: 'prisma/migrations',
    seed: 'node ./prisma/seed.ts',
  },
});
