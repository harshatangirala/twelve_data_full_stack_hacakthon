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

/** Feeds send seconds or milliseconds. Values below 1e12 are seconds (1e12 ms = Sep 2001). */
export function normalizeTime(t: number): Time {
  return t < 1e12 ? Math.round(t * 1000) : t;
}
