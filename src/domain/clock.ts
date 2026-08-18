/**
 * Clock — the single seam through which time enters the system.
 *
 * `Date.now()` and `new Date()` are banned inside `src/domain/**` (enforced by
 * `scripts/check-determinism.sh`). Time is injected instead.
 *
 * This is not test sugar. The Trust Score, the anomaly threshold and the
 * deterministic demo replay are all functions of "now"; if any of them read
 * the wall clock directly, none of them could be reproduced — not in a test,
 * and not on stage twice in a row.
 */

export type Clock = {
  /** The current instant, as far as the caller is concerned. */
  now(): Date;
};

/** Real time. The only clock the production path uses. */
export const systemClock: Clock = {
  now: () => new Date(),
};

/** A clock frozen at one instant. */
export function fixedClock(instant: Date | string): Clock {
  const frozen = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(frozen.getTime())) {
    throw new RangeError(`fixedClock: invalid instant ${String(instant)}`);
  }
  return { now: () => new Date(frozen.getTime()) };
}

/**
 * A clock that starts at `instant` and only moves when told to. Useful for
 * exercising day-boundary and ageing behaviour without sleeping.
 */
export function manualClock(instant: Date | string): Clock & {
  advanceMs(ms: number): void;
  advanceDays(days: number): void;
} {
  let current = (typeof instant === 'string' ? new Date(instant) : instant).getTime();
  if (Number.isNaN(current)) {
    throw new RangeError(`manualClock: invalid instant ${String(instant)}`);
  }
  return {
    now: () => new Date(current),
    advanceMs: (ms: number) => {
      current += ms;
    },
    advanceDays: (days: number) => {
      current += days * MS_PER_DAY;
    },
  };
}

export const MS_PER_DAY = 86_400_000;

/** Whole days between two instants, truncated toward zero. */
export function daysBetween(from: Date, to: Date): number {
  return Math.trunc((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/** A new Date `days` after `from`. Does not mutate the input. */
export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * MS_PER_DAY);
}
