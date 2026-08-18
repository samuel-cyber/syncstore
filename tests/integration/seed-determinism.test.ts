/**
 * Seeding is deterministic end-to-end.
 *
 * The unit tests prove the dataset is a pure function of `now`. This proves the
 * property survives the round trip through PostgreSQL: seed, hash every row,
 * seed again, hash again, and require the two hashes to match.
 *
 * That is the property the demo depends on — PRD §21 requires the full demo to
 * be repeatable "from a clean state without data corruption". If reseeding
 * drifted, the scripted demo would diverge on the second run.
 *
 * Requires `npm run pg` in another terminal.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrismaClient } from '../../src/db/client.ts';
import { buildSeedData, DEMO_EPOCH } from '../../src/demo/seedData.ts';
import { reseed } from '../../src/demo/seedWriter.ts';
import type { PrismaClient } from '../../src/generated/prisma/client.ts';
import { freshSchema, type Db } from '../support/db.ts';

const SCHEMA = 'test_seed_determinism';

let db: Db;
let prisma: PrismaClient;

/**
 * Content hash of every table, computed inside Postgres so it reflects stored
 * values rather than anything the application layer might normalise.
 */
async function databaseFingerprint(): Promise<Map<string, string>> {
  const tables = await db.query<{ table_name: string }>(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
      AND table_name <> '_prisma_migrations'
    ORDER BY table_name
  `);

  const fingerprint = new Map<string, string>();
  for (const { table_name: table } of tables) {
    // to_jsonb over the whole row captures every column without naming them,
    // so a new column cannot silently escape this check. Ordering by the text
    // form makes the hash independent of physical row order.
    const rows = await db.query<{ digest: string | null; n: string }>(`
      SELECT md5(string_agg(body, '|' ORDER BY body)) AS digest, count(*)::text AS n
      FROM (SELECT to_jsonb(t)::text AS body FROM "${table}" t) s
    `);
    fingerprint.set(table, `${rows[0]?.n ?? '0'}:${rows[0]?.digest ?? 'empty'}`);
  }
  return fingerprint;
}

/**
 * Guards the drift tests below. A "no rows differ" query passes trivially on an
 * empty table, so every such test must first prove there is data to disagree
 * about.
 */
async function assertRowCountAtLeast(table: string, minimum: number): Promise<void> {
  const rows = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${table}"`);
  const actual = Number(rows[0]?.n ?? '0');
  assert.ok(
    actual >= minimum,
    `${table} has ${actual} rows, expected at least ${minimum} — the check below would pass vacuously`,
  );
}

before(async () => {
  db = await freshSchema('seed_determinism');
  prisma = createPrismaClient({ schema: SCHEMA });
  await reseed(prisma, buildSeedData(new Date(DEMO_EPOCH)), { schema: SCHEMA });
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

test('seeding twice produces an identical database', async () => {
  // `before` has already seeded once.
  const first = await databaseFingerprint();

  await reseed(prisma, buildSeedData(new Date(DEMO_EPOCH)), { schema: SCHEMA });
  const second = await databaseFingerprint();

  assert.deepEqual(
    Object.fromEntries(second),
    Object.fromEntries(first),
    'reseeding changed the database contents',
  );

  // Guard against the hash passing because everything is empty.
  const populated = [...first.entries()].filter(([, value]) => !value.startsWith('0:'));
  assert.ok(populated.length >= 15, `expected most tables populated, got ${populated.length}`);
});

test('the seeded ledger agrees with the seeded projections', async () => {
  await assertRowCountAtLeast('transactions', 10);
  await assertRowCountAtLeast('allocations', 5);
  // The projections are derived data. Recompute them straight from the stored
  // facts and require agreement — the same invariant the projection engine
  // will have to satisfy in the ledger phase.
  const drift = await db.query<{
    invoice_ref: string;
    stored_paid: string;
    actual_paid: string;
    stored_credited: string;
    actual_credited: string;
    status: string;
  }>(`
    SELECT t.invoice_ref,
           t.amount_paid_minor::text        AS stored_paid,
           COALESCE(a.total, 0)::text       AS actual_paid,
           t.amount_credited_minor::text    AS stored_credited,
           COALESCE(j.total, 0)::text       AS actual_credited,
           t.status::text                   AS status
    FROM transactions t
    LEFT JOIN (
      SELECT transaction_id, SUM(amount_minor) AS total
      FROM allocations WHERE reverses_allocation_id IS NULL
      GROUP BY transaction_id
    ) a ON a.transaction_id = t.id
    LEFT JOIN (
      SELECT transaction_id, SUM(amount_minor) AS total
      FROM adjustments WHERE direction = 'CREDIT' AND transaction_id IS NOT NULL
      GROUP BY transaction_id
    ) j ON j.transaction_id = t.id
    WHERE t.amount_paid_minor <> COALESCE(a.total, 0)
       OR t.amount_credited_minor <> COALESCE(j.total, 0)
  `);

  assert.deepEqual(drift, [], 'transaction projections disagree with the underlying facts');
});

test('seeded credit exposure equals outstanding obligations', async () => {
  await assertRowCountAtLeast('credit_accounts', 3);
  const drift = await db.query(`
    SELECT c.name,
           ca.exposure_minor::text AS stored,
           COALESCE(o.total, 0)::text AS actual
    FROM credit_accounts ca
    JOIN customers c ON c.id = ca.customer_id
    LEFT JOIN (
      SELECT customer_id,
             SUM(amount_minor - amount_paid_minor - amount_credited_minor) AS total
      FROM transactions
      WHERE status <> 'CANCELLED'
        AND amount_minor - amount_paid_minor - amount_credited_minor > 0
      GROUP BY customer_id
    ) o ON o.customer_id = ca.customer_id
    WHERE ca.exposure_minor <> COALESCE(o.total, 0)
  `);

  assert.deepEqual(drift, [], 'credit exposure disagrees with outstanding obligations');
});

test('the seeded ledger event sequence is strictly increasing in time', async () => {
  await assertRowCountAtLeast('ledger_events', 20);
  const rows = await db.query<{ backwards: string }>(`
    SELECT count(*)::text AS backwards
    FROM (
      SELECT occurred_at,
             LAG(occurred_at) OVER (ORDER BY seq) AS previous
      FROM ledger_events
    ) s
    WHERE previous IS NOT NULL AND occurred_at < previous
  `);
  assert.equal(rows[0]?.backwards, '0', 'ledger seq order disagrees with occurrence order');
});

test('re-ingesting a seeded payment event is refused by the idempotency key', async () => {
  // This is the FR-D6 guarantee at the point it matters: the exact key the
  // simulator would resend.
  await assertRowCountAtLeast('payment_events', 10);
  const message = await db.expectFailure(`
    INSERT INTO payment_events
      (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
    SELECT gen_random_uuid(), distributor_id, idempotency_key, provider,
           provider_event_id || '-retry', kind, outcome, payload_raw, occurred_at
    FROM payment_events
    ORDER BY received_at
    LIMIT 1
  `);
  assert.match(message, /payment_events_idempotency_key_key/);
});
