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
import pg from 'pg';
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
 * Reads the target schema out of a connection string's `?schema=` parameter,
 * defaulting to `public`.
 *
 * Prisma 7's driver adapter does NOT parse `?schema=` itself — it only honours
 * the `schema` option. Without this, the adapter never issues `SET search_path`
 * and queries land wherever the session happens to point.
 */
export function schemaFromUrl(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    return parsed.searchParams.get('schema') || 'public';
  } catch {
    return 'public';
  }
}

/**
 * Builds a client.
 *
 * The schema is resolved from `options.schema`, else the URL's `?schema=`, else
 * `public`, and requested two ways: as a libpq startup option (which a real
 * PostgreSQL server applies per connection) and as the adapter's `schema`
 * option.
 *
 * On the bundled PGlite dev server neither takes effect: it shares one
 * PostgreSQL session across all TCP connections and ignores startup options
 * (docs/DATA_MODEL.md §7), so there `search_path` is whatever the last
 * connection set. That is why `tests/support/db.ts` restores it to `public` on
 * close — without it a finished test run leaves the shared session pointing at a
 * dropped schema and the next `db:seed` fails with "table does not exist".
 */
export function createPrismaClient(options?: {
  connectionString?: string;
  schema?: string;
}): PrismaClient {
  const connectionString = options?.connectionString ?? databaseUrl();
  const schema = options?.schema ?? schemaFromUrl(connectionString);

  const pool = new pg.Pool({ connectionString, options: `-c search_path="${schema}"` });

  return new PrismaClient({
    // disposeExternalPool: $disconnect() must close the pool we created,
    // otherwise a test process finishes with an open handle and hangs.
    adapter: new PrismaPg(pool, { schema, disposeExternalPool: true }),
  });
}
