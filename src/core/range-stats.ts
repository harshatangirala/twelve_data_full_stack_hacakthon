import type { BarSeries } from './bar-series.ts';
import type { Time } from './types.ts';

const YEAR_MS = 365 * 86_400_000;

export interface RangeStats {
  fromIndex: number;
  toIndex: number;
  from: Time;
  to: Time;
  bars: number;
  durationMs: number;
  open: number;
  close: number;
  change: number;
  changePct: number;
  high: number;
  low: number;
  highTime: Time;
  lowTime: Time;
  rangePct: number;
  /**
   * Worst peak-to-trough fall that the bars PROVE happened, as a ratio (negative). Inside one bar only the order
   * open -> {high, low} -> close is known, so a bar's high counts against its own close and every later price, never
   * against its own low. A conservative bound: the true drawdown can only be larger.
   */
  maxDrawdownPct: number;
  /** Best trough-to-peak rise that the bars prove (positive), same ordering rule. */
  maxRunUpPct: number;
  /**
   * Annualised standard deviation of close-to-close log returns between ADJACENT bars (returns across a missing
   * interval or a market closure are skipped), on a 24/7 calendar. NaN with fewer than 2 returns.
   */
  realizedVolPct: number;
  /** Kaufman efficiency ratio: |net move| / sum of |bar-to-bar moves|. 1 = straight line, near 0 = chop. */
  efficiency: number;
  volume: number;
  upBars: number;
  downBars: number;
}

/** Pure statistics over bars [i0, i1] (inclusive, either order). */
export function rangeStats(s: BarSeries, i0: number, i1: number): RangeStats | null {
  const n = s.length;
  if (!n) return null;
  let a = Math.max(0, Math.min(n - 1, Math.min(i0, i1)));
  let b = Math.max(0, Math.min(n - 1, Math.max(i0, i1)));
  if (a > b) [a, b] = [b, a];
  const open = s.o[a];
  const close = s.c[b];
  let high = -Infinity;
  let low = Infinity;
  let highTime = s.t[a];
  let lowTime = s.t[a];
  // Inside one bar we do not know whether the high or the low came first. Only the open is known to come first,
  // so a bar's own high is compared with later lows (and its own low with later highs), never with each other.
  let peak = s.o[a];
  let trough = s.o[a];
  let mdd = 0;
  let mru = 0;
  let volume = 0;
  let up = 0;
  let down = 0;
  let path = 0;
  let prev = open;
  let sumR = 0;
  let sumR2 = 0;
  let nr = 0;
  for (let i = a; i <= b; i++) {
    const h = s.h[i];
    const l = s.l[i];
    if (h > high) {
      high = h;
      highTime = s.t[i];
    }
    if (l < low) {
      low = l;
      lowTime = s.t[i];
    }
    const o = s.o[i];
    if (o > peak) peak = o;
    if (o < trough) trough = o;
    const dd = (l - peak) / peak;
    if (dd < mdd) mdd = dd;
    const ru = (h - trough) / trough;
    if (ru > mru) mru = ru;
    if (h > peak) peak = h;
    if (l < trough) trough = l;
    // The close comes after both of the bar's extremes.
    const c = s.c[i];
    const ddc = (c - peak) / peak;
    if (ddc < mdd) mdd = ddc;
    const ruc = (c - trough) / trough;
    if (ruc > mru) mru = ruc;
    volume += s.v[i];
    if (s.c[i] > s.o[i]) up++;
    else if (s.c[i] < s.o[i]) down++;
    path += Math.abs(s.c[i] - prev);
    prev = s.c[i];
    if (i > a && s.t[i] - s.t[i - 1] === s.tf && s.c[i - 1] > 0 && s.c[i] > 0) {
      const r = Math.log(s.c[i] / s.c[i - 1]);
      sumR += r;
      sumR2 += r * r;
      nr++;
    }
  }
  const change = close - open;
  let vol = NaN;
  if (nr >= 2) {
    const mean = sumR / nr;
    const variance = Math.max(0, (sumR2 - nr * mean * mean) / (nr - 1));
    vol = Math.sqrt(variance) * Math.sqrt(YEAR_MS / s.tf);
  }
  return {
    fromIndex: a,
    toIndex: b,
    from: s.t[a],
    to: s.t[b] + s.tf,
    bars: b - a + 1,
    durationMs: s.t[b] + s.tf - s.t[a],
    open,
    close,
    change,
    changePct: open ? change / open : 0,
    high,
    low,
    highTime,
    lowTime,
    rangePct: low > 0 ? (high - low) / low : 0,
    maxDrawdownPct: mdd,
    maxRunUpPct: mru,
    realizedVolPct: vol,
    efficiency: path > 0 ? Math.abs(change) / path : 0,
    volume,
    upBars: up,
    downBars: down,
  };
}
