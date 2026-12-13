import type { Bar, Tick, Time, TimeframeId } from './types.ts';
import { BarSeries, SRC_BACKFILL, SRC_FORMING, SRC_HISTORY, SRC_LIVE, sanitizeBars } from './bar-series.ts';
import { TickTape } from './tick-tape.ts';
import { bucketStart, normalizeTime, tfMs } from './timeframe.ts';

export interface IntegrityStats {
  ticks: number;
  applied: number;
  duplicates: number;
  outOfOrder: number;
  lateMerged: number;
  gapFills: number;
  stale: number;
  invalid: number;
  historicalIgnored: number;
  repairedBars: number;
  /** Bars that were missing (gap or outage) and were restored from the authoritative source. */
  backfilledBars: number;
  /** Closed live bars replaced by the authoritative aggregate ("settlement"). */
  settledBars: number;
  /** Settled bars whose OHLC differed from what the live ticks had built. */
  correctedBars: number;
  gapsDetected: number;
  reconnects: number;
  lastTickTime: number;
  lastTickAt: number;
}

export type TickStatus = 'applied' | 'duplicate' | 'invalid' | 'stale';

export interface SeriesChange {
  tf: TimeframeId;
  kind: 'append' | 'update' | 'insert' | 'ignored' | 'stale';
  index: number;
  /** For appends: number of whole buckets skipped since the previous bar (a missing interval). */
  missing: number;
}

export interface TickOutcome {
  status: TickStatus;
  changes: SeriesChange[];
}

export interface InstrumentOptions {
  dedupeWindow?: number;
  tickCapacity?: number;
}

export function freshStats(): IntegrityStats {
  return {
    ticks: 0, applied: 0, duplicates: 0, outOfOrder: 0, lateMerged: 0, gapFills: 0, stale: 0, invalid: 0,
    historicalIgnored: 0, repairedBars: 0, backfilledBars: 0, settledBars: 0, correctedBars: 0, gapsDetected: 0, reconnects: 0,
    lastTickTime: -Infinity, lastTickAt: 0,
  };
}

/**
 * One symbol: its bar series per timeframe, the raw tick tape, and the update rules.
 *
 * UPDATE RULES (the contract a port must reproduce):
 *  R1 Validate: non-finite or non-positive price, or non-finite time -> `invalid`, dropped.
 *  R2 De-duplicate: key = id, else time|price|dayVolume|volume, over a sliding window of recent keys -> `duplicate`, dropped.
 *     Distinct prices inside the same second are NOT duplicates (the real feed sends several per second).
 *  R3 Bucket: b = floor(time / tf) * tf, computed independently for every loaded timeframe.
 *  R4 b newer than the last bar -> append. If whole buckets were skipped, that is a missing interval:
 *     it is reported (never filled with invented flat bars).
 *  R5 b equals an existing bar -> merge: high = max, low = min, close = price only if time >= latest tick time seen
 *     for that bar, open = price only if time < earliest tick time seen. This makes the result independent of
 *     arrival order: a shuffled stream builds the same bars as a sorted one.
 *  R6 b falls in a hole between bars (a late tick for a missing interval) -> insert a bar there.
 *  R7 b older than all held bars -> `stale`, dropped (we cannot place it honestly).
 *  R8 Closed history bars and backfilled bars are authoritative: ticks never modify them.
 */
export class Instrument {
  readonly symbol: string;
  readonly series = new Map<TimeframeId, BarSeries>();
  readonly tape: TickTape;
  readonly stats: IntegrityStats = freshStats();
  /** What the live candle said before settlement replaced it, per timeframe and bar time (bounded). */
  readonly corrections = new Map<TimeframeId, Map<number, [o: number, h: number, l: number, c: number]>>();
  private readonly seen = new Set<string>();
  private readonly ring: string[];
  private ringPos = 0;
  private dayVolume = NaN;

  constructor(symbol: string, opts: InstrumentOptions = {}) {
    this.symbol = symbol;
    this.ring = new Array<string>(Math.max(64, opts.dedupeWindow ?? 4096)).fill('');
    this.tape = new TickTape(opts.tickCapacity ?? 100_000);
  }

  get(tf: TimeframeId): BarSeries {
    let s = this.series.get(tf);
    if (!s) {
      s = new BarSeries(tfMs(tf));
      this.series.set(tf, s);
    }
    return s;
  }

  /** Replace a timeframe's bars. Live bars newer than the history survive (see BarSeries.load). Returns bars loaded. */
  setHistory(tf: TimeframeId, bars: readonly Bar[], formingLast = true, now = NaN): number {
    const s = this.get(tf);
    const r = s.load(bars, formingLast, now);
    this.stats.repairedBars += r.repaired;
    // A correction is only meaningful while the bar on screen still differs from what the live ticks built.
    const fixes = this.corrections.get(tf);
    if (fixes) {
      for (const [t, live] of fixes) {
        const i = s.indexOf(t);
        if (i < 0 || (s.o[i] === live[0] && s.h[i] === live[1] && s.l[i] === live[2] && s.c[i] === live[3])) fixes.delete(t);
      }
    }
    return s.length;
  }

  prependHistory(tf: TimeframeId, bars: readonly Bar[]): number {
    const r = this.get(tf).prepend(bars);
    this.stats.repairedBars += r.repaired;
    return r.inserted;
  }

  /**
   * Bars re-fetched after a reconnect or a detected gap.
   * Closed buckets: the provider is authoritative, so the bar is replaced (or inserted into the hole).
   * The still-forming bucket: merged (extremes widened) so live ticks are not thrown away.
   * Returns the indices of bars inserted (in order) so the viewport can stay anchored.
   */
  /**
   * Merge authoritative bars for a range we already show (after a gap, an outage, or on a settlement pass).
   * - forming bucket: only widens high/low, live ticks keep owning open/close;
   * - missing closed bucket: inserted and marked SRC_BACKFILL ("healed", drawn with a provenance mark);
   * - existing closed bucket: replaced and marked SRC_HISTORY ("settled"); late ticks for it are ignored from then on.
   */
  mergeBackfill(tf: TimeframeId, bars: readonly Bar[], now: Time, fillMissing = true): { inserted: number[]; settled: number; corrected: number } {
    const s = this.get(tf);
    const current = bucketStart(now, s.tf);
    const inserted: number[] = [];
    let settled = 0;
    let corrected = 0;
    for (const b of sanitizeBars(bars).bars) {
      if (s.length && b.time < s.t[0]) continue; // older than our window: that is history paging, not backfill
      const i = s.indexOf(b.time);
      if (b.time >= current) {
        if (i >= 0) {
          if (b.high > s.h[i]) s.h[i] = b.high;
          if (b.low < s.l[i]) s.l[i] = b.low;
          s.version++;
        } else if (fillMissing) {
          const r = s.upsert(b.time, b.open, b.high, b.low, b.close, b.volume ?? 0, SRC_FORMING, b.time, b.time);
          if (r.kind !== 'update') inserted.push(r.index);
        }
        continue;
      }
      if (i < 0) {
        // A bar we never received live (inside a gap, or after the last bar during an outage).
        if (!fillMissing) continue;
        const r = s.upsert(b.time, b.open, b.high, b.low, b.close, b.volume ?? 0, SRC_BACKFILL, b.time, b.time + s.tf - 1);
        if (r.kind !== 'update') inserted.push(r.index);
        continue;
      }
      const wasLive = s.src[i] === SRC_LIVE || s.src[i] === SRC_FORMING;
      if (wasLive) {
        settled++;
        if (s.o[i] !== b.open || s.h[i] !== b.high || s.l[i] !== b.low || s.c[i] !== b.close) {
          corrected++;
          let byTime = this.corrections.get(tf);
          if (!byTime) this.corrections.set(tf, (byTime = new Map()));
          byTime.set(b.time, [s.o[i], s.h[i], s.l[i], s.c[i]]);
          if (byTime.size > 2000) byTime.delete(byTime.keys().next().value as number);
        }
      }
      const src = s.src[i] === SRC_BACKFILL ? SRC_BACKFILL : SRC_HISTORY;
      s.upsert(b.time, b.open, b.high, b.low, b.close, b.volume ?? s.v[i], src, b.time, b.time + s.tf - 1);
    }
    this.stats.backfilledBars += inserted.length;
    this.stats.settledBars += settled;
    this.stats.correctedBars += corrected;
    return { inserted, settled, corrected };
  }

  private remember(key: string): void {
    const old = this.ring[this.ringPos];
    if (old) this.seen.delete(old);
    this.ring[this.ringPos] = key;
    this.ringPos = (this.ringPos + 1) % this.ring.length;
    this.seen.add(key);
  }

  applyTick(tick: Tick, now: number): TickOutcome {
    const st = this.stats;
    st.ticks++;
    const time = typeof tick.time === 'number' ? normalizeTime(tick.time) : NaN;
    const price = tick.price;
    if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) {
      st.invalid++;
      return { status: 'invalid', changes: [] };
    }
    // Any valid frame, even a repeat, proves the stream is alive: the status badge ages from here.
    st.lastTickAt = now;
    const key = tick.id ?? `${time}|${price}|${tick.dayVolume ?? ''}|${tick.volume ?? ''}`;
    if (this.seen.has(key)) {
      st.duplicates++;
      return { status: 'duplicate', changes: [] };
    }
    this.remember(key);

    const late = time < st.lastTickTime;
    if (late) st.outOfOrder++;

    let dv = 0;
    if (tick.volume !== undefined && Number.isFinite(tick.volume)) {
      dv = Math.max(0, tick.volume);
    } else if (tick.dayVolume !== undefined && Number.isFinite(tick.dayVolume) && !late) {
      // Only in-order ticks move the cumulative counter; a decrease means a new session.
      if (Number.isFinite(this.dayVolume) && tick.dayVolume >= this.dayVolume) dv = tick.dayVolume - this.dayVolume;
      this.dayVolume = tick.dayVolume;
    }

    const changes: SeriesChange[] = [];
    let placed = false;
    for (const [tf, s] of this.series) {
      const ch = applyToSeries(s, tf, time, price, dv);
      changes.push(ch);
      if (ch.kind === 'stale') continue;
      placed = true;
      if (ch.kind === 'ignored') st.historicalIgnored++;
      else if (ch.kind === 'insert') st.gapFills++;
      else if (ch.kind === 'update' && late) st.lateMerged++;
      if (ch.kind === 'append' && ch.missing > 0) st.gapsDetected++;
    }
    if (!placed && this.series.size > 0) {
      st.stale++;
      return { status: 'stale', changes };
    }
    st.applied++;
    if (time > st.lastTickTime) st.lastTickTime = time;
    st.lastTickAt = now;
    this.tape.add(time, price);
    return { status: 'applied', changes };
  }
}

function applyToSeries(s: BarSeries, tf: TimeframeId, time: Time, price: number, dv: number): SeriesChange {
  const b = bucketStart(time, s.tf);
  const n = s.length;
  if (n === 0 || b > s.t[n - 1]) {
    const missing = n === 0 ? 0 : Math.max(0, Math.round((b - s.t[n - 1]) / s.tf) - 1);
    const r = s.upsert(b, price, price, price, price, dv, SRC_LIVE, time, time);
    return { tf, kind: 'append', index: r.index, missing };
  }
  const i = b === s.t[n - 1] ? n - 1 : s.indexOf(b);
  if (i < 0) {
    if (b < s.t[0]) return { tf, kind: 'stale', index: -1, missing: 0 };
    const r = s.upsert(b, price, price, price, price, dv, SRC_LIVE, time, time);
    return { tf, kind: 'insert', index: r.index, missing: 0 };
  }
  const src = s.src[i];
  if (src === SRC_HISTORY || src === SRC_BACKFILL) return { tf, kind: 'ignored', index: i, missing: 0 };
  if (price > s.h[i]) s.h[i] = price;
  if (price < s.l[i]) s.l[i] = price;
  if (time >= s.lt[i]) {
    s.c[i] = price;
    s.lt[i] = time;
  }
  if (time < s.ft[i]) {
    s.o[i] = price;
    s.ft[i] = time;
  }
  s.v[i] += dv;
  s.version++;
  return { tf, kind: 'update', index: i, missing: 0 };
}
