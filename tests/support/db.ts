/**
 * Shared test helpers for tests that need a real PostgreSQL database.
 *
 * Every test file gets its own isolated schema, so files can run without
 * interfering with each other and without depending on execution order.
 *
 * IMPORTANT — bundled dev server limitation
 * -----------------------------------------
 * `@electric-sql/pglite-socket` multiplexes every TCP connection onto a single
 * PGlite instance, and SESSION STATE IS SHARED between connections. Two
 * connections that each `SET search_path` will clobber one another, which
 * silently sends queries to the wrong schema.
 *
 * Two consequences, both handled here:
 *
 *   1. `query()` prefixes each statement with its own `SET search_path`, so a
 *      statement can never inherit another connection's schema.
 *   2. `npm test` runs test files with `--test-concurrency=1`.
 *
 * Neither applies to a real PostgreSQL server, where sessions are properly
 * isolated. Both are cheap, so they stay on regardless of the target.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { Client } from 'pg';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', '..', 'prisma', 'migrations');

export type Db = {
  readonly client: Client;
  /** The dedicated schema this handle operates in. */
  readonly schema: string;
  /** Run SQL and return rows. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL, resolving to the error message instead of throwing. */
  expectFailure(sql: string, params?: unknown[]): Promise<string>;
  close(): Promise<void>;
};

/** Reads every migration's SQL in lexical (i.e. chronological) order. */
export async function migrationSql(): Promise<string[]> {
  const dirs = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  return Promise.all(
    dirs.map((d) => readFile(join(MIGRATIONS_DIR, d, 'migration.sql'), 'utf8')),
  );
}

/**
 * Connects to the database in DATABASE_URL, creates a dedicated schema named
 * after the caller, and applies all migrations into it.
 *
 * Requires `npm run pg` to be running (or DATABASE_URL pointed at any
 * PostgreSQL server).
 */
export async function freshSchema(name: string): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — copy .env.example to .env');

  const schema = `test_${name.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`;
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach PostgreSQL at ${url.replace(/:[^:@/]*@/, ':***@')}.\n` +
        'Start the bundled local database in another terminal with `npm run pg`, ' +
        'then apply migrations with `npm run db:deploy`.\n' +
        `Underlying error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // If setup fails, the connection must still be released — a live `pg` client
  // is an open handle that would keep the test process alive indefinitely
  // instead of reporting the failure.
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.query(`CREATE SCHEMA "${schema}"`);

    // Migrations are written unqualified, so the schema is pinned in the same
    // round trip as the DDL — see the session-sharing note at the top.
    for (const sql of await migrationSql()) {
      await client.query(`SET search_path TO "${schema}"; ${sql}`);
    }
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }

  const query = async <T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]> => {
    if (params?.length) {
      // Parameterized statements cannot be batched with a SET, so pin the
      // schema first. Safe because test files run serially.
      await client.query(`SET search_path TO "${schema}"`);
      const res = await client.query(sql, params as never);
      return res.rows as T[];
    }
    const res = await client.query(`SET search_path TO "${schema}"; ${sql}`);
    // A batched simple query returns an array of results; take the last.
    const result = Array.isArray(res) ? res[res.length - 1] : res;
    return (result?.rows ?? []) as T[];
  };

  return {
    client,
    schema,
    query,
    async expectFailure(sql: string, params?: unknown[]) {
      try {
        await query(sql, params);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      throw new Error(`Expected SQL to fail but it succeeded: ${sql.slice(0, 120)}`);
    },
    async close() {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      // Leave the session pointing somewhere that exists. On the bundled PGlite
      // server the session is shared, so a dangling search_path from this file
      // would break the next process to connect (including `npm run db:seed`).
      await client.query('SET search_path TO public').catch(() => {});
      await client.end();
    },
  };
}
