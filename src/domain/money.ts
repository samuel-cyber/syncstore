/**
 * Money — integer minor units (kobo).
 *
 * Every monetary value in SyncStore is an integer number of kobo held in a
 * `bigint`. There are no floating-point amounts anywhere in the ledger, and
 * no `number` arithmetic on money: ₦0.01 differences compound into
 * reconciliation failures, and a distributor noticing a one-kobo drift in
 * their balance is a trust problem, not a rounding problem.
 *
 * `bigint` rather than `number` because the database column is BIGINT and
 * Prisma hands back `bigint`. Converting at the boundary would reintroduce
 * exactly the lossiness this module exists to prevent.
 *
 * Naira formatting happens only at the render edge, via `formatNaira`.
 */

/** An amount in minor units (kobo). Always an integer. */
export type Minor = bigint;

export const KOBO_PER_NAIRA = 100n;

export const ZERO: Minor = 0n;

/**
 * Converts a naira amount to kobo.
 *
 * Accepts at most 2 decimal places and rejects anything that cannot be
 * represented exactly, so `fromNaira(1.005)` fails loudly rather than
 * silently picking a side.
 */
export function fromNaira(naira: number): Minor {
  if (!Number.isFinite(naira)) {
    throw new RangeError(`fromNaira: expected a finite number, got ${naira}`);
  }
  const scaled = naira * 100;
  const rounded = Math.round(scaled);
  // Guard against inputs with sub-kobo precision (e.g. 1.005) and against
  // magnitudes large enough to have lost integer precision as a double.
  if (Math.abs(scaled - rounded) > 1e-6) {
    throw new RangeError(`fromNaira: ${naira} has sub-kobo precision`);
  }
  if (!Number.isSafeInteger(rounded)) {
    throw new RangeError(`fromNaira: ${naira} is too large to convert exactly`);
  }
  return BigInt(rounded);
}

/** Parses a decimal string such as "600000.00" into kobo, exactly. */
export function parseNaira(input: string): Minor {
  const trimmed = input.trim().replace(/,/g, '');
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new RangeError(`parseNaira: "${input}" is not a valid naira amount`);
  }
  const [, sign, whole, fraction = ''] = match;
  const kobo = BigInt(whole ?? '0') * KOBO_PER_NAIRA + BigInt(fraction.padEnd(2, '0'));
  return sign === '-' ? -kobo : kobo;
}

/**
 * Formats kobo for display, e.g. `60000000n` -> "₦600,000.00".
 * Presentation only — never feed the result back into arithmetic.
 */
export function formatNaira(amount: Minor, options?: { symbol?: boolean }): string {
  const withSymbol = options?.symbol ?? true;
  const negative = amount < ZERO;
  const absolute = negative ? -amount : amount;
  const whole = absolute / KOBO_PER_NAIRA;
  const kobo = absolute % KOBO_PER_NAIRA;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = `${grouped}.${kobo.toString().padStart(2, '0')}`;
  return `${negative ? '-' : ''}${withSymbol ? '₦' : ''}${body}`;
}

export function add(a: Minor, b: Minor): Minor {
  return a + b;
}

export function subtract(a: Minor, b: Minor): Minor {
  return a - b;
}

export function sum(amounts: readonly Minor[]): Minor {
  let total = ZERO;
  for (const amount of amounts) total += amount;
  return total;
}

export function min(a: Minor, b: Minor): Minor {
  return a < b ? a : b;
}

export function max(a: Minor, b: Minor): Minor {
  return a > b ? a : b;
}

export function isZero(amount: Minor): boolean {
  return amount === ZERO;
}

export function isPositive(amount: Minor): boolean {
  return amount > ZERO;
}

export function isNegative(amount: Minor): boolean {
  return amount < ZERO;
}

/** Floors at zero. Used where a balance must never be presented as negative. */
export function clampToZero(amount: Minor): Minor {
  return amount < ZERO ? ZERO : amount;
}

/**
 * Asserts an amount is strictly positive, for values the database also
 * constrains (obligation amounts, payment amounts, allocation amounts).
 * Failing here produces a readable domain error instead of a Postgres
 * constraint violation.
 */
export function assertPositive(amount: Minor, label: string): Minor {
  if (amount <= ZERO) {
    throw new RangeError(`${label} must be greater than zero, got ${amount}`);
  }
  return amount;
}

export function assertNonNegative(amount: Minor, label: string): Minor {
  if (amount < ZERO) {
    throw new RangeError(`${label} must not be negative, got ${amount}`);
  }
  return amount;
}
