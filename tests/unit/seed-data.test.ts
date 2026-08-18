/**
 * The seeded dataset must be internally consistent BEFORE it reaches the
 * database, and identical on every build. These tests run against the pure
 * dataset, so they need no PostgreSQL.
 *
 * Several assertions here deliberately mirror database CHECK constraints. That
 * duplication is the point: a violation shows up as a readable test failure
 * with the offending invoice named, instead of a Postgres constraint error
 * during seeding.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildSeedData, DEMO_EPOCH, idFor, resolveSeedNow } from '../../src/demo/seedData.ts';
import { formatNaira, ZERO } from '../../src/domain/money.ts';

const NOW = new Date(DEMO_EPOCH);
const data = buildSeedData(NOW);

/** Stable serialization that can cope with BigInt and Date. */
function fingerprint(value: unknown): string {
  const json = JSON.stringify(value, (_key, raw) => {
    if (typeof raw === 'bigint') return `bigint:${raw.toString()}`;
    return raw;
  });
  return createHash('sha256').update(json ?? '').digest('hex');
}

test('idFor produces stable, well-formed UUIDs', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(idFor('customer:grace'), uuid);
  assert.equal(idFor('customer:grace'), idFor('customer:grace'));
  assert.notEqual(idFor('customer:grace'), idFor('customer:chidi'));
});

test('building the dataset twice yields identical data', () => {
  const again = buildSeedData(new Date(DEMO_EPOCH));
  assert.equal(fingerprint(data), fingerprint(again));
});

test('the dataset is a pure function of `now`', () => {
  const shifted = buildSeedData(new Date('2026-09-01T09:00:00.000Z'));
  // Same shape, different instants.
  assert.equal(shifted.transactions.length, data.transactions.length);
  assert.notEqual(fingerprint(shifted), fingerprint(data));
});

test('resolveSeedNow defaults to the pinned epoch and validates overrides', () => {
  assert.equal(resolveSeedNow(undefined).toISOString(), DEMO_EPOCH);
  assert.equal(resolveSeedNow('   ').toISOString(), DEMO_EPOCH);
  assert.equal(
    resolveSeedNow('2026-01-02T03:04:05.000Z').toISOString(),
    '2026-01-02T03:04:05.000Z',
  );
  assert.throws(() => resolveSeedNow('not-a-date'), /not a valid date/);
});

test('primary keys are unique within every table', () => {
  const tables: [string, { id: string }[]][] = [
    ['users', data.users],
    ['customers', data.customers],
    ['channels', data.channels],
    ['creditAccounts', data.creditAccounts],
    ['transactions', data.transactions],
    ['lineItems', data.lineItems],
    ['paymentEvents', data.paymentEvents],
    ['payments', data.payments],
    ['allocations', data.allocations],
    ['adjustments', data.adjustments],
    ['exceptions', data.exceptions],
    ['exceptionNotes', data.exceptionNotes],
    ['exceptionEvidence', data.exceptionEvidence],
    ['behaviourSnapshots', data.behaviourSnapshots],
    ['messageEvents', data.messageEvents],
    ['auditEvents', data.auditEvents],
  ];
  for (const [label, rows] of tables) {
    const ids = new Set(rows.map((r) => r.id));
    assert.equal(ids.size, rows.length, `${label} has duplicate ids`);
  }
});

test('payment idempotency keys and provider event ids are unique', () => {
  const keys = new Set(data.paymentEvents.map((e) => e.idempotencyKey));
  assert.equal(keys.size, data.paymentEvents.length, 'duplicate idempotency key in seed');

  const providerIds = new Set(
    data.paymentEvents.map((e) => `${e.provider}:${e.providerEventId}`),
  );
  assert.equal(providerIds.size, data.paymentEvents.length, 'duplicate provider event id in seed');
});

test('ledger dedupe keys are unique', () => {
  const keys = new Set(data.ledgerEvents.map((e) => e.dedupeKey));
  assert.equal(keys.size, data.ledgerEvents.length);
});

test('invoice references are unique per distributor', () => {
  const refs = new Set(data.transactions.map((t) => `${t.distributorId}:${t.invoiceRef}`));
  assert.equal(refs.size, data.transactions.length);
});

test('every transaction projection equals the sum of its own facts', () => {
  for (const transaction of data.transactions) {
    const allocated = data.allocations
      .filter((a) => a.transactionId === transaction.id && a.reversesAllocationId === null)
      .reduce((total, a) => total + a.amountMinor, ZERO);
    const credited = data.adjustments
      .filter((a) => a.transactionId === transaction.id && a.direction === 'CREDIT')
      .reduce((total, a) => total + a.amountMinor, ZERO);

    assert.equal(
      transaction.amountPaidMinor,
      allocated,
      `${transaction.invoiceRef}: amountPaidMinor disagrees with its allocations`,
    );
    assert.equal(
      transaction.amountCreditedMinor,
      credited,
      `${transaction.invoiceRef}: amountCreditedMinor disagrees with its adjustments`,
    );
  }
});

test('transaction status is derived correctly from settled value', () => {
  for (const t of data.transactions) {
    const settled = t.amountPaidMinor + t.amountCreditedMinor;
    const expected =
      settled === ZERO ? 'OPEN' : settled >= t.amountMinor ? 'SETTLED' : 'PARTIALLY_PAID';
    assert.equal(t.status, expected, `${t.invoiceRef} has the wrong status`);
  }
});

test('no obligation is over-settled (mirrors the database CHECK)', () => {
  for (const t of data.transactions) {
    assert.ok(
      t.amountPaidMinor + t.amountCreditedMinor <= t.amountMinor,
      `${t.invoiceRef} is over-settled: ` +
        `${formatNaira(t.amountPaidMinor + t.amountCreditedMinor)} of ${formatNaira(t.amountMinor)}`,
    );
    assert.ok(t.amountMinor > ZERO, `${t.invoiceRef} has a non-positive amount`);
    assert.ok(t.dueDate.getTime() >= t.issuedAt.getTime(), `${t.invoiceRef} is due before issue`);
  }
});

test('credit account exposure equals outstanding across that customer', () => {
  for (const account of data.creditAccounts) {
    const expected = data.transactions
      .filter((t) => t.customerId === account.customerId && t.status !== 'CANCELLED')
      .reduce((total, t) => {
        const outstanding = t.amountMinor - t.amountPaidMinor - t.amountCreditedMinor;
        return outstanding > ZERO ? total + outstanding : total;
      }, ZERO);
    assert.equal(account.exposureMinor, expected, 'exposure projection is wrong');
  }
});

test('payment allocation projection equals the sum of its allocations', () => {
  for (const payment of data.payments) {
    const allocated = data.allocations
      .filter((a) => a.paymentId === payment.id && a.reversesAllocationId === null)
      .reduce((total, a) => total + a.amountMinor, ZERO);
    assert.equal(payment.allocatedMinor, allocated, `payment ${payment.id} projection is wrong`);
    assert.ok(payment.allocatedMinor <= payment.amountMinor, 'payment is over-allocated');
  }
});

test('an allocated payment always has a customer (mirrors the database CHECK)', () => {
  for (const payment of data.payments) {
    if (payment.allocatedMinor > ZERO) {
      assert.ok(payment.customerId, `allocated payment ${payment.id} has no customer`);
    }
  }
});

test('allocations never cross customers', () => {
  const transactionCustomer = new Map(data.transactions.map((t) => [t.id, t.customerId]));
  const paymentCustomer = new Map(data.payments.map((p) => [p.id, p.customerId]));
  for (const allocation of data.allocations) {
    assert.equal(
      paymentCustomer.get(allocation.paymentId),
      transactionCustomer.get(allocation.transactionId),
      `allocation ${allocation.id} spans two customers`,
    );
  }
});

test('line item totals are the product they claim to be', () => {
  for (const item of data.lineItems) {
    assert.equal(
      item.lineTotalMinor,
      item.unitPriceMinor * BigInt(item.quantity),
      `line item ${item.id} total is not quantity x unit price`,
    );
  }
});

test('ledger events are in chronological order', () => {
  for (let i = 1; i < data.ledgerEvents.length; i += 1) {
    const previous = data.ledgerEvents[i - 1]?.occurredAt.getTime() ?? 0;
    const current = data.ledgerEvents[i]?.occurredAt.getTime() ?? 0;
    assert.ok(current >= previous, `ledger event ${i} goes backwards in time`);
  }
});

test('every ledger event reference points at a row that exists', () => {
  const transactionIds = new Set(data.transactions.map((t) => t.id));
  const paymentIds = new Set(data.payments.map((p) => p.id));
  const exceptionIds = new Set(data.exceptions.map((e) => e.id));
  const customerIds = new Set(data.customers.map((c) => c.id));

  for (const event of data.ledgerEvents) {
    if (event.transactionId) assert.ok(transactionIds.has(event.transactionId), event.dedupeKey);
    if (event.paymentId) assert.ok(paymentIds.has(event.paymentId), event.dedupeKey);
    if (event.exceptionId) assert.ok(exceptionIds.has(event.exceptionId), event.dedupeKey);
    if (event.customerId) assert.ok(customerIds.has(event.customerId), event.dedupeKey);
    assert.ok(
      event.amountMinor === null || event.amountMinor >= ZERO,
      `${event.dedupeKey} has a negative amount`,
    );
  }
});

test('exception resolution timestamps agree with status', () => {
  const terminal = new Set(['RESOLVED_UPHELD', 'RESOLVED_REJECTED', 'WITHDRAWN']);
  for (const exception of data.exceptions) {
    if (terminal.has(exception.status)) {
      assert.ok(exception.resolvedAt, `${exception.id} is terminal but unresolved`);
      assert.ok(exception.resolvedAt.getTime() >= exception.openedAt.getTime());
    } else {
      assert.equal(exception.resolvedAt, null, `${exception.id} is open but has resolvedAt`);
    }
    assert.ok(
      exception.transactionId !== null || exception.paymentId !== null,
      `${exception.id} has no subject`,
    );
  }
});

test('the withheld Trust Score carries no score or band', () => {
  const snapshot = data.behaviourSnapshots[0];
  assert.ok(snapshot);
  assert.equal(snapshot.status, 'INSUFFICIENT_HISTORY');
  assert.equal(snapshot.score, null);
  assert.equal(snapshot.band, null);
  // FR-G2: below 5 transactions AND below 30 days.
  assert.ok(snapshot.transactionCount < 5);
  assert.ok(snapshot.tenureDays < 30);
});

test("Grace's cement invoice reproduces the PRD ledger example", () => {
  const invoice = data.transactions.find((t) => t.invoiceRef === 'INV-1006');
  assert.ok(invoice, 'INV-1006 is missing from the seed');
  assert.equal(formatNaira(invoice.amountMinor), '₦600,000.00');
  assert.equal(formatNaira(invoice.amountPaidMinor), '₦300,000.00');
  assert.equal(
    formatNaira(invoice.amountMinor - invoice.amountPaidMinor - invoice.amountCreditedMinor),
    '₦300,000.00',
  );
  assert.equal(invoice.status, 'PARTIALLY_PAID');

  const dispute = data.exceptions.find((e) => e.transactionId === invoice.id);
  assert.ok(dispute, 'the short-delivery dispute is missing');
  assert.equal(dispute.type, 'SHORT_DELIVERY');
  assert.equal(dispute.status, 'UNDER_REVIEW');
  assert.equal(formatNaira(dispute.claimedAmountMinor ?? ZERO), '₦36,000.00');
});

test('exactly one payment is left unattributed for the review queue', () => {
  const unmatched = data.payments.filter((p) => p.matchStatus === 'UNMATCHED');
  assert.equal(unmatched.length, 1);
  const [orphan] = unmatched;
  assert.ok(orphan);
  assert.equal(orphan.customerId, null);
  assert.equal(orphan.allocatedMinor, ZERO);
  assert.equal(
    data.allocations.filter((a) => a.paymentId === orphan.id).length,
    0,
    'the unmatched payment must not be allocated',
  );
});

test('the three demo customers exercise three different paths', () => {
  assert.equal(data.customers.length, 3);
  const byRef = new Map(data.customers.map((c) => [c.externalRef, c]));

  const grace = byRef.get('GRT-001');
  const chidi = byRef.get('CBS-002');
  const northgate = byRef.get('NGC-003');
  assert.ok(grace && chidi && northgate);

  const count = (customerId: string) =>
    data.transactions.filter((t) => t.customerId === customerId).length;

  // Grace and Chidi clear the FR-G2 transaction gate; Northgate does not.
  assert.ok(count(grace.id) >= 5, 'Grace should have enough history to score');
  assert.ok(count(chidi.id) >= 5, 'Chidi should have enough history to score');
  assert.ok(count(northgate.id) < 5, 'Northgate should be below the history gate');
});

test("Chidi's payments have stopped while exposure remains, seeding the anomaly demo", () => {
  const chidi = data.customers.find((c) => c.externalRef === 'CBS-002');
  assert.ok(chidi);

  const chidiPayments = data.payments
    .filter((p) => p.customerId === chidi.id)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  const latest = chidiPayments[0];
  assert.ok(latest);

  const daysSinceLastPayment = Math.trunc(
    (NOW.getTime() - latest.occurredAt.getTime()) / 86_400_000,
  );
  // A silent trailing 7-day window is what the velocity detector reads.
  assert.ok(
    daysSinceLastPayment > 7,
    `expected no payments in the last 7 days, found one ${daysSinceLastPayment} days ago`,
  );

  const account = data.creditAccounts.find((a) => a.customerId === chidi.id);
  assert.ok(account);
  assert.ok(account.exposureMinor > ZERO, 'exposure should remain outstanding');
});
