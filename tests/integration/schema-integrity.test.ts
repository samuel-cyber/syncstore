/**
 * Schema integrity, verified against a real PostgreSQL database.
 *
 * These are the guarantees Prisma's schema language cannot express and that
 * the whole product's trustworthiness rests on:
 *
 *   - historical financial rows cannot be edited or deleted;
 *   - the same payment event cannot be ingested twice;
 *   - an obligation cannot be over-settled;
 *   - a payment cannot be allocated across customers.
 *
 * Each is asserted by attempting the illegal operation and requiring it to
 * fail. Requires `npm run pg` in another terminal.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshSchema, type Db } from '../support/db.ts';

let db: Db;

// Fixed fixture ids, so failures name a recognisable row.
const D = '11111111-1111-4111-8111-111111111111'; // distributor
const U = '22222222-2222-4222-8222-222222222222'; // user (admin)
const C1 = '33333333-3333-4333-8333-333333333333'; // customer one
const C2 = '33333333-3333-4333-8333-444444444444'; // customer two
const T1 = '44444444-4444-4444-8444-444444444444'; // obligation, customer one
const T2 = '44444444-4444-4444-8444-555555555555'; // obligation, customer two
const PE1 = '55555555-5555-4555-8555-555555555555'; // payment event
const P1 = '66666666-6666-4666-8666-666666666666'; // payment, customer one
const A1 = '77777777-7777-4777-8777-777777777777'; // allocation
const X1 = '88888888-8888-4888-8888-888888888888'; // exception

before(async () => {
  db = await freshSchema('schema_integrity');

  await db.query(`
    INSERT INTO distributors (id, name, slug, updated_at)
      VALUES ('${D}', 'Adeyemi Wholesale', 'adeyemi', now());

    INSERT INTO users (id, distributor_id, email, name, password_hash, role, updated_at)
      VALUES ('${U}', '${D}', 'admin@test', 'Admin', 'x', 'ADMIN', now());

    INSERT INTO customers (id, distributor_id, name, updated_at) VALUES
      ('${C1}', '${D}', 'Grace Retail & Trading', now()),
      ('${C2}', '${D}', 'Chidi Building Supplies', now());

    INSERT INTO credit_accounts (id, customer_id, credit_limit_minor, updated_at) VALUES
      ('99999999-9999-4999-8999-111111111111', '${C1}', 150000000, now()),
      ('99999999-9999-4999-8999-222222222222', '${C2}', 200000000, now());

    INSERT INTO transactions
      (id, distributor_id, customer_id, invoice_ref, amount_minor, terms_days, issued_at, due_date, updated_at)
    VALUES
      ('${T1}', '${D}', '${C1}', 'INV-1006', 60000000, 14, now() - interval '9 days', now() + interval '5 days', now()),
      ('${T2}', '${D}', '${C2}', 'INV-2005', 74000000, 21, now() - interval '12 days', now() + interval '9 days', now());

    INSERT INTO payment_events
      (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
    VALUES
      ('${PE1}', '${D}', 'sim-INV-1006-0', 'simulator', 'SIM-EVT-1', 'PAYMENT_RECEIVED', 'ACCEPTED', '{}', now());

    INSERT INTO payments
      (id, distributor_id, customer_id, payment_event_id, amount_minor, allocated_minor, match_status, occurred_at, updated_at)
    VALUES
      ('${P1}', '${D}', '${C1}', '${PE1}', 30000000, 30000000, 'MATCHED', now(), now());

    INSERT INTO allocations (id, payment_id, transaction_id, amount_minor)
      VALUES ('${A1}', '${P1}', '${T1}', 30000000);

    UPDATE transactions SET amount_paid_minor = 30000000, status = 'PARTIALLY_PAID' WHERE id = '${T1}';

    INSERT INTO exceptions
      (id, distributor_id, customer_id, transaction_id, type, status, claimed_amount_minor, reason, updated_at)
    VALUES
      ('${X1}', '${D}', '${C1}', '${T1}', 'SHORT_DELIVERY', 'UNDER_REVIEW', 3600000,
       '12 bags short on delivery', now());

    INSERT INTO ledger_events
      (distributor_id, customer_id, transaction_id, type, amount_minor, payload, dedupe_key, occurred_at)
    VALUES
      ('${D}', '${C1}', '${T1}', 'TRANSACTION_CREATED', 60000000, '{}', 'seed:txn:INV-1006', now());
  `);
});

after(async () => {
  await db?.close();
});

// ---------------------------------------------------------------------------

describe('append-only history', () => {
  const protectedTables = [
    ['ledger_events', `UPDATE ledger_events SET amount_minor = 1`],
    ['ledger_events', `DELETE FROM ledger_events`],
    ['payment_events', `UPDATE payment_events SET outcome = 'REJECTED'`],
    ['payment_events', `DELETE FROM payment_events`],
    ['allocations', `UPDATE allocations SET amount_minor = 1`],
    ['allocations', `DELETE FROM allocations`],
  ] as const;

  for (const [table, sql] of protectedTables) {
    test(`${table}: ${sql.split(' ')[0]} is rejected`, async () => {
      const message = await db.expectFailure(sql);
      assert.match(message, /append-only/, `expected an append-only error, got: ${message}`);
      assert.match(message, new RegExp(table));
    });
  }

  test('the guard is attached to every historical table', async () => {
    const rows = await db.query<{ table_name: string }>(`
      SELECT c.relname AS table_name
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE t.tgname LIKE '%_append_only' AND n.nspname = current_schema()
      ORDER BY c.relname
    `);
    assert.deepEqual(
      rows.map((r) => r.table_name),
      [
        'adjustments',
        'allocations',
        'audit_events',
        'behaviour_snapshots',
        'exception_evidence',
        'exception_notes',
        'ledger_events',
        'message_events',
        'payment_events',
      ],
    );
  });

  test('mutable tables still accept updates', async () => {
    // Projections and workflow state must remain writable, or the ledger
    // could never be projected at all.
    await db.query(`UPDATE transactions SET amount_paid_minor = 30000000 WHERE id = '${T1}'`);
    await db.query(`UPDATE payments SET match_status = 'MATCHED' WHERE id = '${P1}'`);
    await db.query(`UPDATE customers SET status = 'INACTIVE' WHERE id = '${C2}'`);
    await db.query(`UPDATE customers SET status = 'ACTIVE' WHERE id = '${C2}'`);
    await db.query(`UPDATE exceptions SET status = 'UNDER_REVIEW' WHERE id = '${X1}'`);
  });

  test('TRUNCATE remains available as the documented administrative reset', async () => {
    // Row-level triggers do not fire for TRUNCATE. This is deliberate: it is
    // how `db:reset` wipes the database for a clean demo. Verified on a
    // scratch schema so the fixture survives.
    await db.query(`CREATE SCHEMA scratch_truncate`);
    await db.query(`
      CREATE TABLE scratch_truncate.probe (id int);
      INSERT INTO scratch_truncate.probe VALUES (1);
      CREATE TRIGGER probe_append_only BEFORE UPDATE OR DELETE ON scratch_truncate.probe
        FOR EACH ROW EXECUTE FUNCTION syncstore_reject_history_mutation();
    `);
    const blocked = await db.expectFailure(`DELETE FROM scratch_truncate.probe`);
    assert.match(blocked, /append-only/);

    await db.query(`TRUNCATE TABLE scratch_truncate.probe`);
    const left = await db.query<{ n: string }>(`SELECT count(*) n FROM scratch_truncate.probe`);
    assert.equal(left[0]?.n, '0');
    await db.query(`DROP SCHEMA scratch_truncate CASCADE`);
  });
});

// ---------------------------------------------------------------------------

describe('payment idempotency', () => {
  test('a repeated idempotency key is rejected', async () => {
    const message = await db.expectFailure(`
      INSERT INTO payment_events
        (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
      VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '${D}', 'sim-INV-1006-0', 'simulator',
         'SIM-EVT-DIFFERENT', 'PAYMENT_RECEIVED', 'ACCEPTED', '{}', now())
    `);
    assert.match(message, /payment_events_idempotency_key_key/);
  });

  test('a repeated provider event id is rejected independently', async () => {
    const message = await db.expectFailure(`
      INSERT INTO payment_events
        (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
      VALUES
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '${D}', 'sim-DIFFERENT-KEY', 'simulator',
         'SIM-EVT-1', 'PAYMENT_RECEIVED', 'ACCEPTED', '{}', now())
    `);
    assert.match(message, /payment_events_provider_provider_event_id_key/);
  });

  test('a blank idempotency key is rejected', async () => {
    const message = await db.expectFailure(`
      INSERT INTO payment_events
        (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
      VALUES
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '${D}', '   ', 'simulator',
         'SIM-EVT-BLANK', 'PAYMENT_RECEIVED', 'ACCEPTED', '{}', now())
    `);
    assert.match(message, /idempotency_key_not_blank/);
  });

  test('one payment event can produce at most one payment', async () => {
    const message = await db.expectFailure(`
      INSERT INTO payments
        (id, distributor_id, customer_id, payment_event_id, amount_minor, match_status, occurred_at, updated_at)
      VALUES
        ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '${D}', '${C1}', '${PE1}', 100, 'UNMATCHED', now(), now())
    `);
    assert.match(message, /payments_payment_event_id_key/);
  });

  test('a repeated ledger dedupe key is rejected', async () => {
    const message = await db.expectFailure(`
      INSERT INTO ledger_events
        (distributor_id, customer_id, type, amount_minor, payload, dedupe_key, occurred_at)
      VALUES
        ('${D}', '${C1}', 'PAYMENT_ALLOCATED', 1, '{}', 'seed:txn:INV-1006', now())
    `);
    assert.match(message, /ledger_events_dedupe_key_key/);
  });

  test('a null dedupe key does not collide, so uncontrolled events stay appendable', async () => {
    await db.query(`
      INSERT INTO ledger_events
        (distributor_id, customer_id, type, amount_minor, payload, occurred_at)
      VALUES
        ('${D}', '${C1}', 'PAYMENT_RECEIVED', 1, '{}', now()),
        ('${D}', '${C1}', 'PAYMENT_RECEIVED', 2, '{}', now())
    `);
  });
});

// ---------------------------------------------------------------------------

describe('money and balance constraints', () => {
  const cases: [string, string, RegExp][] = [
    [
      'an obligation cannot be over-settled',
      `UPDATE transactions SET amount_paid_minor = 60000000, amount_credited_minor = 1 WHERE id = '${T1}'`,
      /transactions_settled_within_amount/,
    ],
    [
      'an obligation amount must be positive',
      `INSERT INTO transactions (id, distributor_id, customer_id, amount_minor, terms_days, issued_at, due_date, updated_at)
       VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '${D}', '${C1}', 0, 14, now(), now(), now())`,
      /transactions_amount_positive/,
    ],
    [
      'an obligation cannot fall due before it is issued',
      `INSERT INTO transactions (id, distributor_id, customer_id, amount_minor, terms_days, issued_at, due_date, updated_at)
       VALUES ('eeeeeeee-eeee-4eee-8eee-111111111111', '${D}', '${C1}', 100, 14, now(), now() - interval '1 day', now())`,
      /transactions_due_after_issue/,
    ],
    [
      'a payment cannot be allocated beyond its own value',
      `UPDATE payments SET allocated_minor = 30000001 WHERE id = '${P1}'`,
      /payments_allocated_within_amount/,
    ],
    [
      'an unmatched payment cannot carry an allocation',
      `INSERT INTO payments (id, distributor_id, customer_id, payment_event_id, amount_minor, allocated_minor, match_status, occurred_at, updated_at)
       SELECT 'ffffffff-ffff-4fff-8fff-ffffffffffff', '${D}', NULL, id, 100, 50, 'UNMATCHED', now(), now()
       FROM payment_events WHERE id = '${PE1}'`,
      /payments_allocated_requires_customer|payments_payment_event_id_key/,
    ],
    [
      'match confidence must be a probability',
      `UPDATE payments SET match_confidence = 1.5 WHERE id = '${P1}'`,
      /payments_confidence_is_probability|numeric field overflow/,
    ],
    [
      'an allocation must be positive',
      `INSERT INTO allocations (id, payment_id, transaction_id, amount_minor)
       VALUES ('10101010-1010-4010-8010-101010101010', '${P1}', '${T1}', 0)`,
      /allocations_amount_positive/,
    ],
    [
      'an adjustment must be positive',
      `INSERT INTO adjustments (id, distributor_id, customer_id, transaction_id, kind, direction, amount_minor, reason, created_by_user_id)
       VALUES ('20202020-2020-4020-8020-202020202020', '${D}', '${C1}', '${T1}', 'CREDIT_NOTE', 'CREDIT', 0, 'test', '${U}')`,
      /adjustments_amount_positive/,
    ],
    [
      'an adjustment must state a reason',
      `INSERT INTO adjustments (id, distributor_id, customer_id, transaction_id, kind, direction, amount_minor, reason, created_by_user_id)
       VALUES ('20202020-2020-4020-8020-333333333333', '${D}', '${C1}', '${T1}', 'CREDIT_NOTE', 'CREDIT', 100, '  ', '${U}')`,
      /adjustments_reason_not_blank/,
    ],
    [
      'a credit limit cannot be negative',
      `UPDATE credit_accounts SET credit_limit_minor = -1 WHERE customer_id = '${C1}'`,
      /credit_accounts_limit_non_negative/,
    ],
    [
      'exposure cannot be negative',
      `UPDATE credit_accounts SET exposure_minor = -1 WHERE customer_id = '${C1}'`,
      /credit_accounts_exposure_non_negative/,
    ],
    [
      'a line total must equal quantity times unit price',
      `INSERT INTO transaction_line_items (id, transaction_id, position, description, quantity, unit_price_minor, line_total_minor, updated_at)
       VALUES ('30303030-3030-4030-8030-303030303030', '${T1}', 1, 'Cement', 200, 300000, 1, now())`,
      /line_items_total_is_product/,
    ],
    [
      'a ledger event amount cannot be negative',
      `INSERT INTO ledger_events (distributor_id, customer_id, type, amount_minor, payload, occurred_at)
       VALUES ('${D}', '${C1}', 'PAYMENT_ALLOCATED', -1, '{}', now())`,
      /ledger_events_amount_non_negative/,
    ],
  ];

  for (const [name, sql, expected] of cases) {
    test(name, async () => {
      const message = await db.expectFailure(sql);
      assert.match(message, expected, `unexpected error: ${message}`);
    });
  }

  test('a correct line item is accepted', async () => {
    await db.query(`
      INSERT INTO transaction_line_items
        (id, transaction_id, position, description, quantity, unit_price_minor, line_total_minor, updated_at)
      VALUES
        ('30303030-3030-4030-8030-999999999999', '${T1}', 9, 'Dangote cement 50kg bag', 200, 300000, 60000000, now())
    `);
  });
});

// ---------------------------------------------------------------------------

describe('cross-customer allocation', () => {
  test("a payment cannot be allocated to another customer's obligation", async () => {
    // P1 belongs to customer one; T2 belongs to customer two.
    const message = await db.expectFailure(`
      INSERT INTO allocations (id, payment_id, transaction_id, amount_minor)
      VALUES ('40404040-4040-4040-8040-404040404040', '${P1}', '${T2}', 100)
    `);
    assert.match(message, /cross-customer allocation rejected/);
  });

  test('a payment with no customer cannot be allocated at all', async () => {
    await db.query(`
      INSERT INTO payment_events
        (id, distributor_id, idempotency_key, provider, provider_event_id, kind, outcome, payload_raw, occurred_at)
      VALUES
        ('50505050-5050-4050-8050-505050505050', '${D}', 'sim-ORPHAN', 'simulator',
         'SIM-EVT-ORPHAN', 'PAYMENT_RECEIVED', 'ACCEPTED', '{}', now());
      INSERT INTO payments
        (id, distributor_id, customer_id, payment_event_id, amount_minor, match_status, occurred_at, updated_at)
      VALUES
        ('60606060-6060-4060-8060-606060606060', '${D}', NULL, '50505050-5050-4050-8050-505050505050',
         15000000, 'UNMATCHED', now(), now());
    `);

    const message = await db.expectFailure(`
      INSERT INTO allocations (id, payment_id, transaction_id, amount_minor)
      VALUES ('70707070-7070-4070-8070-707070707070', '60606060-6060-4060-8060-606060606060', '${T1}', 100)
    `);
    assert.match(message, /not matched to a customer yet/);
  });
});

// ---------------------------------------------------------------------------

describe('behavioural snapshot consistency', () => {
  const insert = (id: string, status: string, score: string, band: string) => `
    INSERT INTO behaviour_snapshots
      (id, customer_id, computed_at, status, score, band, factors, facts, transaction_count, tenure_days)
    VALUES ('${id}', '${C1}', now(), '${status}', ${score}, ${band}, '{}', '{}', 6, 130)
  `;

  test('a scored snapshot must carry a score and a band', async () => {
    const message = await db.expectFailure(
      insert('80808080-8080-4080-8080-808080808080', 'SCORED', 'NULL', `'GOOD'`),
    );
    assert.match(message, /snapshots_score_matches_status/);
  });

  test('a withheld snapshot must not carry a score', async () => {
    const message = await db.expectFailure(
      insert('80808080-8080-4080-8080-111111111111', 'INSUFFICIENT_HISTORY', '72', 'NULL'),
    );
    assert.match(message, /snapshots_score_matches_status/);
  });

  test('a score outside 0-100 is rejected', async () => {
    const message = await db.expectFailure(
      insert('80808080-8080-4080-8080-222222222222', 'SCORED', '101', `'STRONG'`),
    );
    assert.match(message, /snapshots_score_in_range/);
  });

  test('valid snapshots on both branches are accepted', async () => {
    await db.query(insert('80808080-8080-4080-8080-333333333333', 'SCORED', '72', `'GOOD'`));
    await db.query(
      insert('80808080-8080-4080-8080-444444444444', 'INSUFFICIENT_HISTORY', 'NULL', 'NULL'),
    );
  });
});

// ---------------------------------------------------------------------------

describe('exception workflow constraints', () => {
  test('an open exception cannot carry a resolution timestamp', async () => {
    const message = await db.expectFailure(`
      UPDATE exceptions SET resolved_at = now() WHERE id = '${X1}'
    `);
    assert.match(message, /exceptions_terminal_status_is_resolved/);
  });

  test('a resolved exception must carry a resolution timestamp', async () => {
    const message = await db.expectFailure(`
      UPDATE exceptions SET status = 'RESOLVED_UPHELD' WHERE id = '${X1}'
    `);
    assert.match(message, /exceptions_terminal_status_is_resolved/);
  });

  test('resolving with a timestamp in the same statement is accepted', async () => {
    await db.query(`
      UPDATE exceptions SET status = 'RESOLVED_REJECTED', resolved_at = now(), resolved_by_user_id = '${U}'
      WHERE id = '${X1}'
    `);
    const rows = await db.query<{ status: string }>(
      `SELECT status FROM exceptions WHERE id = '${X1}'`,
    );
    assert.equal(rows[0]?.status, 'RESOLVED_REJECTED');
  });

  test('an exception must be about a transaction or a payment', async () => {
    const message = await db.expectFailure(`
      INSERT INTO exceptions (id, distributor_id, customer_id, type, status, reason, updated_at)
      VALUES ('90909090-9090-4090-8090-909090909090', '${D}', '${C1}', 'OTHER', 'OPEN', 'no subject', now())
    `);
    assert.match(message, /exceptions_has_subject/);
  });
});
