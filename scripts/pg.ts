/**
 * Local PostgreSQL for development and tests.
 *
 * Boots PGlite (real PostgreSQL 18 compiled to WebAssembly) and exposes it on
 * a TCP port speaking the genuine Postgres wire protocol. Prisma Migrate,
 * Prisma Client and psql all connect to it exactly as they would to a normal
 * server.
 *
 * This exists so the project has zero external dependencies: no Docker, no
 * system Postgres install, nothing to start on stage. Point DATABASE_URL at a
 * real PostgreSQL server instead and nothing else in the codebase changes.
 *
 *   npm run pg            start, persisting to $PG_DATA_DIR
 *   npm run pg -- --fresh delete the data directory first
 */
import { mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import 'dotenv/config';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const host = process.env.PG_HOST ?? '127.0.0.1';
const port = Number(process.env.PG_PORT ?? 5432);
const dataDir = resolve(process.env.PG_DATA_DIR ?? '.data/pg');
// pglite-socket defaults to a single connection. Prisma opens a pool, and the
// test suite adds a raw client alongside it, so the default would drop
// connections under perfectly ordinary use.
const maxConnections = Number(process.env.PG_MAX_CONNECTIONS ?? 20);
const fresh = process.argv.includes('--fresh');

if (fresh) {
  await rm(dataDir, { recursive: true, force: true });
  console.log(`[pg] removed ${dataDir}`);
}

// PGlite creates its data directory non-recursively, so the parent must exist.
await mkdir(dirname(dataDir), { recursive: true });

const db = await PGlite.create({ dataDir });
const { rows } = await db.query<{ version: string }>('select version()');
console.log(`[pg] ${rows[0]?.version.split(' on ')[0] ?? 'PostgreSQL'}`);

const server = new PGLiteSocketServer({ db, port, host, maxConnections });
await server.start();
console.log(`[pg] listening on ${host}:${port}  (data: ${dataDir}, maxConnections: ${maxConnections})`);
console.log('[pg] press Ctrl+C to stop');

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.log(`\n[pg] ${signal} — shutting down`);
  await server.stop();
  await db.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
