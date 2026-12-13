import type { BarSeries } from './bar-series.ts';

export type IndicatorType = 'ema' | 'sma';

export interface IndicatorSpec {
  id: string;
  type: IndicatorType;
  period: number;
  color: string;
}

/**
 * Full recompute over the series. Deliberate choice: O(n) per change is ~50 microseconds for 5k bars,
 * and it stays correct when late ticks or backfill rewrite bars in the middle of the series,
 * which an incremental (append-only) EMA silently gets wrong.
 */
export function computeIndicator(type: IndicatorType, period: number, s: BarSeries): Float64Array {
  const n = s.length;
  const out = new Float64Array(n).fill(NaN);
  const p = Math.max(1, Math.floor(period));
  const c = s.c;
  if (type === 'sma') {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += c[i];
      if (i >= p) sum -= c[i - p];
      if (i >= p - 1) out[i] = sum / p;
    }
    return out;
  }
  const k = 2 / (p + 1);
  let ema = NaN;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (i < p) {
      sum += c[i];
      if (i === p - 1) {
        ema = sum / p;
        out[i] = ema;
      }
    } else {
      ema = c[i] * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}
