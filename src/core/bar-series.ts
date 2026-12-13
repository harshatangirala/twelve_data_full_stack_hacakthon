import type { Bar, Time } from './types.ts';
import { normalizeTime } from './timeframe.ts';

/** Bar provenance. Drives the merge rules in `instrument.ts`. */
export const SRC_HISTORY = 0; // closed bar from the history provider: authoritative, ticks never change it
export const SRC_FORMING = 1; // newest history bar, may still be forming: ticks extend it
export const SRC_LIVE = 2; // built from live ticks
export const SRC_BACKFILL = 3; // re-fetched after a gap or reconnect: authoritative

export type UpsertKind = 'append' | 'update' | 'insert';

export interface UpsertResult {
  index: number;
  kind: UpsertKind;
}

function growF64(a: Float64Array, cap: number, n: number): Float64Array {
  const b = new Float64Array(cap);
  b.set(a.subarray(0, n));
  return b;
}

function growU8(a: Uint8Array, cap: number, n: number): Uint8Array {
  const b = new Uint8Array(cap);
  b.set(a.subarray(0, n));
  return b;
}

/**
 * Columnar, time-sorted OHLCV store (struct of typed arrays).
 * Flat memory, no per-bar objects, maps 1:1 to Float64List in Dart.
 * Invariant: `t` is strictly increasing over [0, length).
 */
export class BarSeries {
  readonly tf: number;
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  /** Event time of the earliest / latest tick merged into each bar. Decides open/close for late ticks. */
  ft: Float64Array;
  lt: Float64Array;
  src: Uint8Array;
  /** Monotonic mutation counter. Caches (indicators, autoscale) key off it. */
  version = 0;
  /** Set when the history provider reports there is no older data. */
  exhausted = false;
  private n = 0;

  constructor(tf: number, capacity = 256) {
    this.tf = tf;
    this.t = new Float64Array(capacity);
    this.o = new Float64Array(capacity);
    this.h = new Float64Array(capacity);
    this.l = new Float64Array(capacity);
    this.c = new Float64Array(capacity);
    this.v = new Float64Array(capacity);
    this.ft = new Float64Array(capacity);
    this.lt = new Float64Array(capacity);
    this.src = new Uint8Array(capacity);
  }

  get length(): number {
    return this.n;
  }

  get firstTime(): Time {
    return this.n ? this.t[0] : NaN;
  }

  get lastTime(): Time {
    return this.n ? this.t[this.n - 1] : NaN;
  }

  private reserve(extra: number): void {
    const need = this.n + extra;
    if (need <= this.t.length) return;
    let cap = Math.max(16, this.t.length);
    while (cap < need) cap *= 2;
    const n = this.n;
    this.t = growF64(this.t, cap, n);
    this.o = growF64(this.o, cap, n);
    this.h = growF64(this.h, cap, n);
    this.l = growF64(this.l, cap, n);
    this.c = growF64(this.c, cap, n);
    this.v = growF64(this.v, cap, n);
    this.ft = growF64(this.ft, cap, n);
    this.lt = growF64(this.lt, cap, n);
    this.src = growU8(this.src, cap, n);
  }

  private columns(): Float64Array[] {
    return [this.t, this.o, this.h, this.l, this.c, this.v, this.ft, this.lt];
  }

  /** First index with t[i] >= time (binary search). */
  lowerBound(time: Time): number {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.t[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  indexOf(time: Time): number {
    const i = this.lowerBound(time);
    return i < this.n && this.t[i] === time ? i : -1;
  }

  write(i: number, time: Time, o: number, h: number, l: number, c: number, v: number, ft: number, lt: number, src: number): void {
    this.t[i] = time;
    this.o[i] = o;
    this.h[i] = h;
    this.l[i] = l;
    this.c[i] = c;
    this.v[i] = v;
    this.ft[i] = ft;
    this.lt[i] = lt;
    this.src[i] = src;
  }

  /** Make room for `count` bars at index i (shifts later bars right). */
  private openGap(i: number, count: number): void {
    this.reserve(count);
    const n = this.n;
    if (i < n) {
      for (const a of this.columns()) a.copyWithin(i + count, i, n);
      this.src.copyWithin(i + count, i, n);
    }
    this.n = n + count;
  }

  /** Insert or replace the bar that opens at `time`. Keeps time order. */
  upsert(time: Time, o: number, h: number, l: number, c: number, v: number, src: number, ft = time, lt = time): UpsertResult {
    const n = this.n;
    let i: number;
    let kind: UpsertKind;
    if (n === 0 || time > this.t[n - 1]) {
      this.reserve(1);
      i = n;
      this.n = n + 1;
      kind = 'append';
    } else {
      i = this.lowerBound(time);
      if (this.t[i] === time) {
        kind = 'update';
      } else {
        this.openGap(i, 1);
        kind = 'insert';
      }
    }
    this.write(i, time, o, h, l, c, v, ft, lt, src);
    this.version++;
    return { index: i, kind };
  }

  /**
   * Replace everything with validated, sorted, de-duplicated bars. Returns how many bars were repaired and how many
   * live bars were kept.
   * - Live bars NEWER than the last history bar are kept: a slow history response, or a background re-fetch,
   *   must never erase prices that arrived while it was in flight.
   * - A live bar at the same time as the last history bar only widens it (high/low) and keeps its latest close.
   * - The last bar counts as still forming (ticks may extend it) unless `now` shows its bucket closed more than a
   *   minute ago; a closed page is fully authoritative.
   */
  load(bars: readonly Bar[], formingLast: boolean, now = NaN): { repaired: number; kept: number } {
    const clean = sanitizeBars(bars);
    const lastT = clean.bars.length ? clean.bars[clean.bars.length - 1].time : -Infinity;
    const live: number[][] = [];
    for (let i = this.lowerBound(lastT); i < this.n; i++) {
      const src = this.src[i];
      // Live rows survive, and so do rows healed after the gap that are newer than this (possibly stale) page.
      if (src === SRC_LIVE || src === SRC_FORMING || (src === SRC_BACKFILL && this.t[i] > lastT)) {
        live.push([this.t[i], this.o[i], this.h[i], this.l[i], this.c[i], this.v[i], this.ft[i], this.lt[i], src]);
      }
    }
    this.n = 0;
    this.reserve(clean.bars.length + live.length);
    for (const b of clean.bars) {
      const i = this.n++;
      this.write(i, b.time, b.open, b.high, b.low, b.close, b.volume ?? 0, b.time, b.time, SRC_HISTORY);
    }
    const closed = Number.isFinite(now) && lastT + this.tf + 60_000 <= now;
    const forming = formingLast && this.n > 0 && !closed;
    if (forming) this.src[this.n - 1] = SRC_FORMING;
    let kept = 0;
    for (const [t, o, h, l, c, v, ft, lt, src] of live) {
      if (t === lastT) {
        if (!forming) continue; // closed history bar: authoritative
        const i = this.n - 1;
        if (h > this.h[i]) this.h[i] = h;
        if (l < this.l[i]) this.l[i] = l;
        // A tick stamped exactly at the bucket open is still newer than the history row.
        if (lt > t || (src === SRC_LIVE && lt >= t)) {
          this.c[i] = c;
          this.lt[i] = lt;
        }
        kept++;
        continue;
      }
      const i = this.n++;
      this.write(i, t, o, h, l, c, v, ft, lt, src === SRC_BACKFILL ? SRC_BACKFILL : SRC_LIVE);
      kept++;
    }
    this.exhausted = false;
    this.version++;
    return { repaired: clean.repaired, kept };
  }

  /** Insert older bars in front. Bars at or after the first held bar are skipped (held data is fresher). */
  prepend(bars: readonly Bar[]): { inserted: number; repaired: number } {
    const clean = sanitizeBars(bars);
    const first = this.n ? this.t[0] : Infinity;
    const older = clean.bars.filter((b) => b.time < first);
    if (!older.length) return { inserted: 0, repaired: clean.repaired };
    this.openGap(0, older.length);
    for (let i = 0; i < older.length; i++) {
      const b = older[i];
      this.write(i, b.time, b.open, b.high, b.low, b.close, b.volume ?? 0, b.time, b.time, SRC_HISTORY);
    }
    this.version++;
    return { inserted: older.length, repaired: clean.repaired };
  }

  /** Drop the oldest `count` bars (memory cap for long sessions). */
  trimFront(count: number): number {
    const k = Math.min(Math.max(0, count), this.n);
    if (!k) return 0;
    for (const a of this.columns()) a.copyWithin(0, k, this.n);
    this.src.copyWithin(0, k, this.n);
    this.n -= k;
    this.version++;
    return k;
  }

  /** A copy of bar i. Never hands out internal arrays. */
  bar(i: number): Bar {
    return { time: this.t[i], open: this.o[i], high: this.h[i], low: this.l[i], close: this.c[i], volume: this.v[i] };
  }

  clear(): void {
    this.n = 0;
    this.exhausted = false;
    this.version++;
  }
}

export interface SanitizeResult {
  bars: Bar[];
  repaired: number;
  dropped: number;
}

/**
 * Validation rule for any bar entering the core:
 * - non-finite time or price fields: dropped
 * - high/low that do not contain open/close: repaired (high = max, low = min) and counted
 * - unsorted input: sorted; equal times: the last occurrence wins
 */
export function sanitizeBars(input: readonly Bar[]): SanitizeResult {
  const out: Bar[] = [];
  let repaired = 0;
  let dropped = 0;
  for (const b of input) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) {
      dropped++;
      continue;
    }
    let high = b.high;
    let low = b.low;
    const hi = Math.max(b.open, b.high, b.low, b.close);
    const lo = Math.min(b.open, b.high, b.low, b.close);
    if (hi !== high || lo !== low) {
      repaired++;
      high = hi;
      low = lo;
    }
    const volume = b.volume !== undefined && Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    // Outside the range a Date can represent, a time cannot be printed or bucketed: drop the row.
    if (Math.abs(normalizeTime(b.time)) > 8.64e15) {
      dropped++;
      continue;
    }
    out.push({ time: normalizeTime(b.time), open: b.open, high, low, close: b.close, volume });
  }
  out.sort((a, b) => a.time - b.time);
  let w = 0;
  for (let r = 0; r < out.length; r++) {
    if (w > 0 && out[w - 1].time === out[r].time) {
      out[w - 1] = out[r];
      dropped++;
    } else {
      out[w++] = out[r];
    }
  }
  out.length = w;
  return { bars: out, repaired, dropped };
}
