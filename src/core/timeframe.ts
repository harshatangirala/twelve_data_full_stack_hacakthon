import type { Time, TimeframeId } from './types.ts';

export const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1D': 86_400_000,
};

export const TIMEFRAMES: readonly TimeframeId[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1D'];

export function tfMs(tf: TimeframeId): number {
  return TIMEFRAME_MS[tf];
}

export function isTimeframe(x: unknown): x is TimeframeId {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(TIMEFRAME_MS, x);
}

/**
 * Bucket rule (explicit, portable): a bar with open time `b` covers [b, b + tf).
 * Buckets are aligned to UTC epoch multiples, so 1D bars open at 00:00 UTC.
 */
export function bucketStart(t: Time, tf: number): Time {
  return Math.floor(t / tf) * tf;
}

/**
 * Feeds send seconds or milliseconds. Values below 1e11 are seconds: 1e11 s is the year 5138, 1e11 ms is March 1973,
 * so every realistic timestamp of either unit is read correctly (including millisecond dates in the 1970s-2000s).
 */
export function normalizeTime(t: number): Time {
  return t < 1e11 ? Math.round(t * 1000) : t;
}

const SESSION_BREAK_MS = 2 * 3_600_000;

/**
 * Missing-interval rule, shared by the renderer, the integrity counter and the docs (one definition, no drift).
 * Two consecutive bars `diff` ms apart are separated by a feed gap when whole buckets are absent AND the absence
 * cannot be a market closure:
 *  - continuous markets (crypto, 24/7): every absent bucket is a gap;
 *  - intraday bars on session markets: absences shorter than 2 h are gaps, longer ones are treated as closures
 *    (nights, weekends, holidays);
 *  - daily bars on session markets: more than 4 days apart is a gap (a weekend plus a holiday is 4 days).
 */
export function isMissingInterval(diff: number, tf: number, continuous = false): boolean {
  if (diff <= tf) return false;
  if (continuous) return true;
  if (tf >= 86_400_000) return diff > 4 * 86_400_000;
  return diff < SESSION_BREAK_MS || diff <= 2 * tf;
}
