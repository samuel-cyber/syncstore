/**
 * Prisma client construction.
 *
 * Prisma 7 no longer reads the connection URL from `schema.prisma`; it takes a
 * driver adapter instead. `@prisma/adapter-pg` speaks to any PostgreSQL server
 * over the wire, which is why the bundled PGlite-over-TCP server and a real
 * managed Postgres are interchangeable here — only DATABASE_URL differs.
 */
import process from 'node:process';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env, then start the local database with `npm run pg`.',
    );
  }
  return url;
}

/**
 * Builds a client. Pass `schema` to target a non-default Postgres schema —
 * used by tests so each file works in isolation.
 */
export function createPrismaClient(options?: {
  connectionString?: string;
  schema?: string;
}): PrismaClient {
  const connectionString = options?.connectionString ?? databaseUrl();
  const adapter = options?.schema
    ? new PrismaPg({ connectionString }, { schema: options.schema })
    : new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}
