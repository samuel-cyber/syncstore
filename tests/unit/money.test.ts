import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  add,
  assertNonNegative,
  assertPositive,
  clampToZero,
  formatNaira,
  fromNaira,
  isNegative,
  isPositive,
  isZero,
  KOBO_PER_NAIRA,
  max,
  min,
  parseNaira,
  subtract,
  sum,
  ZERO,
} from '../../src/domain/money.ts';

test('fromNaira converts whole naira to kobo', () => {
  assert.equal(fromNaira(600_000), 60_000_000n);
  assert.equal(fromNaira(0), 0n);
  assert.equal(fromNaira(1), 100n);
});

test('fromNaira handles exact two-decimal amounts', () => {
  assert.equal(fromNaira(1.5), 150n);
  assert.equal(fromNaira(0.01), 1n);
  assert.equal(fromNaira(1234.56), 123_456n);
});

test('fromNaira rejects sub-kobo precision rather than silently rounding', () => {
  assert.throws(() => fromNaira(1.005), /sub-kobo precision/);
  assert.throws(() => fromNaira(0.001), /sub-kobo precision/);
});

test('fromNaira rejects non-finite input', () => {
  assert.throws(() => fromNaira(Number.NaN), /finite/);
  assert.throws(() => fromNaira(Number.POSITIVE_INFINITY), /finite/);
});

test('parseNaira parses strings exactly, including grouped input', () => {
  assert.equal(parseNaira('600000'), 60_000_000n);
  assert.equal(parseNaira('600,000.00'), 60_000_000n);
  assert.equal(parseNaira('300000.50'), 30_000_050n);
  assert.equal(parseNaira('0.05'), 5n);
  assert.equal(parseNaira('-1200.25'), -120_025n);
});

test('parseNaira handles a single decimal place as tenths, not hundredths', () => {
  assert.equal(parseNaira('1.5'), 150n);
});

test('parseNaira rejects malformed amounts', () => {
  assert.throws(() => parseNaira('1.234'), /not a valid naira amount/);
  assert.throws(() => parseNaira('abc'), /not a valid naira amount/);
  assert.throws(() => parseNaira(''), /not a valid naira amount/);
});

test('parseNaira is exact at magnitudes where floats are not', () => {
  // 9007199254740993 kobo exceeds Number.MAX_SAFE_INTEGER; bigint keeps it.
  assert.equal(parseNaira('90071992547409.93'), 9_007_199_254_740_993n);
});

test('formatNaira renders kobo as grouped naira', () => {
  assert.equal(formatNaira(60_000_000n), '₦600,000.00');
  assert.equal(formatNaira(30_000_000n), '₦300,000.00');
  assert.equal(formatNaira(3_600_000n), '₦36,000.00');
  assert.equal(formatNaira(0n), '₦0.00');
  assert.equal(formatNaira(5n), '₦0.05');
  assert.equal(formatNaira(1n), '₦0.01');
});

test('formatNaira renders negatives and can omit the symbol', () => {
  assert.equal(formatNaira(-120_025n), '-₦1,200.25');
  assert.equal(formatNaira(60_000_000n, { symbol: false }), '600,000.00');
});

test('formatNaira round-trips through parseNaira', () => {
  for (const amount of [0n, 1n, 99n, 100n, 60_000_000n, 123_456_789n]) {
    assert.equal(parseNaira(formatNaira(amount, { symbol: false })), amount);
  }
});

test('arithmetic helpers operate on kobo', () => {
  assert.equal(add(30_000_000n, 30_000_000n), 60_000_000n);
  assert.equal(subtract(60_000_000n, 30_000_000n), 30_000_000n);
  assert.equal(sum([10n, 20n, 30n]), 60n);
  assert.equal(sum([]), ZERO);
  assert.equal(min(10n, 20n), 10n);
  assert.equal(max(10n, 20n), 20n);
});

test('predicates classify amounts', () => {
  assert.equal(isZero(0n), true);
  assert.equal(isZero(1n), false);
  assert.equal(isPositive(1n), true);
  assert.equal(isPositive(0n), false);
  assert.equal(isNegative(-1n), true);
  assert.equal(isNegative(0n), false);
});

test('clampToZero floors negative balances', () => {
  assert.equal(clampToZero(-500n), ZERO);
  assert.equal(clampToZero(500n), 500n);
  assert.equal(clampToZero(ZERO), ZERO);
});

test('assertions mirror the database CHECK constraints', () => {
  assert.equal(assertPositive(1n, 'amount'), 1n);
  assert.throws(() => assertPositive(0n, 'amount'), /amount must be greater than zero/);
  assert.throws(() => assertPositive(-1n, 'amount'), /amount must be greater than zero/);

  assert.equal(assertNonNegative(0n, 'paid'), 0n);
  assert.throws(() => assertNonNegative(-1n, 'paid'), /paid must not be negative/);
});

test('the PRD worked example balances exactly', () => {
  const obligation = fromNaira(600_000);
  const partialPayment = fromNaira(300_000);
  const shortDeliveryClaim = fromNaira(36_000);

  assert.equal(subtract(obligation, partialPayment), fromNaira(300_000));
  assert.equal(formatNaira(subtract(obligation, partialPayment)), '₦300,000.00');
  // If the short-delivery claim were upheld, the remaining balance would drop
  // by the claimed amount and nothing else.
  assert.equal(
    subtract(subtract(obligation, partialPayment), shortDeliveryClaim),
    fromNaira(264_000),
  );
});

test('KOBO_PER_NAIRA is the only scale factor in the system', () => {
  assert.equal(KOBO_PER_NAIRA, 100n);
});
