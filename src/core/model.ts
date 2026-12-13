import type { Bar, Tick, Time, TimeframeId } from './types.ts';
import { Instrument, type IntegrityStats, type TickStatus } from './instrument.ts';
import type { BarSeries } from './bar-series.ts';
import { SRC_LIVE } from './bar-series.ts';
import { bucketStart, isTimeframe, tfMs } from './timeframe.ts';
import { clampView, fitAll, panBy, toRealtime, xToIndex, zoomAt, indexToX, type TimeScaleState } from './time-scale.ts';
import type { PriceRange } from './price-scale.ts';
import { computeIndicator, type IndicatorSpec, type IndicatorType } from './indicators.ts';
import { rangeStats, type RangeStats } from './range-stats.ts';
import { resolveTheme, type Theme } from './theme.ts';
import { Emitter } from './emitter.ts';
import type { TimeZoneMode } from './format.ts';

export const DIRTY_MAIN = 1;
export const DIRTY_OVERLAY = 2;
export const DIRTY_ALL = 3;
export const TIME_AXIS_H = 28;
export const MIN_AXIS_W = 64;

export type FeedState = 'idle' | 'connecting' | 'live' | 'stale' | 'reconnecting' | 'offline';

export interface FeedStatus {
  state: FeedState;
  attempt?: number;
  /** Epoch ms of the next reconnect attempt. */
  retryAt?: number;
  message?: string;
}

export type ChartEvents = {
  crosshair: { index: number; time: Time; bar: Bar } | null;
  viewport: { from: Time; to: Time; following: boolean; barSpacing: number };
  requestHistory: { symbol: string; timeframe: TimeframeId; before: Time | null; count: number };
  gap: { symbol: string; timeframe: TimeframeId; from: Time; to: Time; missing: number };
  measure: RangeStats | null;
  timeframe: { timeframe: TimeframeId };
};

export interface ChartOptions {
  symbol?: string;
  timeframe?: TimeframeId;
  theme?: 'dark' | 'light' | Partial<Theme>;
  timeZone?: TimeZoneMode;
  /** Decimal places, or 'auto' to infer from the data. */
  pricePrecision?: number | 'auto';
  chartType?: 'candles' | 'line';
  barSpacing?: number;
  /** Empty bars kept to the right of the latest bar while following live data. */
  rightOffset?: number;
  volume?: boolean;
  gapMarkers?: boolean;
  /** Bar X-ray: show the price path inside the hovered bar. */
  xray?: boolean;
  watermark?: boolean;
  /** Bars requested per history page. */
  historyChunk?: number;
  /** Memory cap per timeframe; the oldest bars are dropped beyond it. */
  maxBars?: number;
  /** Short provenance label shown in the legend, e.g. "Twelve Data". */
  sourceLabel?: string;
}

export interface ResolvedOptions {
  symbol: string;
  timeframe: TimeframeId;
  theme: 'dark' | 'light' | Partial<Theme>;
  timeZone: TimeZoneMode;
  pricePrecision: number | 'auto';
  chartType: 'candles' | 'line';
  barSpacing: number;
  rightOffset: number;
  volume: boolean;
  gapMarkers: boolean;
  xray: boolean;
  watermark: boolean;
  historyChunk: number;
  maxBars: number;
  sourceLabel: string;
}

export function resolveOptions(o: ChartOptions, prev?: ResolvedOptions): ResolvedOptions {
  const base: ResolvedOptions = prev ?? {
    symbol: 'SYMBOL',
    timeframe: '1m',
    theme: 'dark',
    timeZone: 'local',
    pricePrecision: 'auto',
    chartType: 'candles',
    barSpacing: 9,
    rightOffset: 5,
    volume: true,
    gapMarkers: true,
    xray: true,
    watermark: true,
    historyChunk: 500,
    maxBars: 50_000,
    sourceLabel: '',
  };
  const r: ResolvedOptions = { ...base };
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (r as unknown as Record<string, unknown>)[k] = v;
  if (!isTimeframe(r.timeframe)) r.timeframe = '1m';
  r.barSpacing = Math.min(64, Math.max(0.5, Number(r.barSpacing) || 9));
  r.rightOffset = Math.max(0, Number(r.rightOffset) || 0);
  r.historyChunk = Math.max(50, Math.floor(Number(r.historyChunk) || 500));
  r.maxBars = Math.max(1000, Math.floor(Number(r.maxBars) || 50_000));
  return r;
}

export interface Crosshair {
  x: number;
  y: number;
  index: number;
}

export interface MeasureState {
  a: number;
  b: number;
  dragging: boolean;
}

export interface IntrabarPath {
  t0: Time;
  t1: Time;
  times: Float64Array;
  prices: Float64Array;
  source: 'ticks' | '1m bars';
}

/**
 * All chart state, and every action that changes it. Pure TypeScript: no DOM, no timers.
 * Actions mark `dirty` (main layer / overlay layer); the host schedules a frame.
 */
export class ChartModel {
  opts: ResolvedOptions;
  theme: Theme;
  inst: Instrument;
  tf: TimeframeId;
  readonly ts: TimeScaleState;
  priceAuto = true;
  manualRange: PriceRange | null = null;
  /** Price range used by the last rendered frame (start point for manual scaling). */
  lastRange: PriceRange | null = null;
  width = 0;
  height = 0;
  dpr = 1;
  /** Price-axis width. Only grows while viewing one series, so live updates never shift the layout. */
  axisW = MIN_AXIS_W;
  crosshair: Crosshair | null = null;
  measure: MeasureState | null = null;
  measureMode = false;
  indicators: IndicatorSpec[] = [];
  feed: FeedStatus = { state: 'idle' };
  loading = false;
  loadingOlder = false;
  private historyFailures = 0;
  private historyRetryAt = 0;
  dirty = DIRTY_ALL;
  readonly events = new Emitter<ChartEvents>();
  private readonly requested = new Set<string>();
  private readonly indCache = new Map<string, { key: string; data: Float64Array }>();
  private pendingCenter = NaN;
  private indSeq = 0;

  constructor(options: ChartOptions = {}) {
    this.opts = resolveOptions(options);
    this.theme = resolveTheme(this.opts.theme);
    this.inst = new Instrument(this.opts.symbol);
    this.tf = this.opts.timeframe;
    this.ts = { spacing: this.opts.barSpacing, rightIndex: this.opts.rightOffset - 1, following: true };
  }

  get series(): BarSeries {
    return this.inst.get(this.tf);
  }

  get plotW(): number {
    return Math.max(1, this.width - this.axisW);
  }

  get plotH(): number {
    return Math.max(1, this.height - TIME_AXIS_H);
  }

  invalidate(mask = DIRTY_ALL): void {
    this.dirty |= mask;
  }

  // ---------------------------------------------------------------- options / size

  setOptions(o: ChartOptions): void {
    const prevSymbol = this.opts.symbol;
    const prevTf = this.tf;
    this.opts = resolveOptions(o, this.opts);
    this.theme = resolveTheme(this.opts.theme);
    if (o.symbol !== undefined && o.symbol !== prevSymbol) this.setSymbol(o.symbol);
    if (o.timeframe !== undefined && this.opts.timeframe !== prevTf) this.setTimeframe(this.opts.timeframe);
    this.invalidate();
  }

  setSize(width: number, height: number, dpr: number): void {
    this.width = Math.max(0, width);
    this.height = Math.max(0, height);
    this.dpr = dpr > 0 ? dpr : 1;
    // Right-anchored: the latest bars stay put while the plot grows or shrinks on the left.
    clampView(this.ts, this.plotW, this.series.length);
    this.invalidate();
  }

  // ---------------------------------------------------------------- data

  setSymbol(symbol: string): void {
    this.inst = new Instrument(symbol);
    this.opts.symbol = symbol;
    this.requested.clear();
    this.indCache.clear();
    this.historyFailures = 0;
    this.historyRetryAt = 0;
    this.loading = false;
    this.loadingOlder = false;
    this.pendingCenter = NaN;
    this.resetInteraction();
    toRealtime(this.ts, 0, this.opts.rightOffset);
    this.invalidate();
  }

  setHistory(bars: readonly Bar[], tf: TimeframeId = this.tf, formingLast = true): void {
    this.inst.setHistory(tf, bars, formingLast);
    if (tf === this.tf) {
      this.historyFailures = 0;
      this.historyRetryAt = 0;
      this.loading = false;
      this.loadingOlder = false;
      this.requested.clear();
      this.axisW = MIN_AXIS_W;
      this.restoreCenter();
    }
    this.invalidate();
  }

  prependHistory(bars: readonly Bar[], tf: TimeframeId = this.tf, exhausted = false): number {
    const k = this.inst.prependHistory(tf, bars);
    const s = this.inst.get(tf);
    if (exhausted || k === 0) s.exhausted = true;
    if (tf === this.tf) {
      this.historyFailures = 0;
      this.historyRetryAt = 0;
      this.loadingOlder = false;
      if (k > 0) this.shiftIndices(0, k);
    }
    this.invalidate();
    return k;
  }

  /** Re-fetched bars after a reconnect or a detected gap. Returns bars replaced. */
  applyBackfill(bars: readonly Bar[], tf: TimeframeId, now: Time, fillMissing = true): { healed: number; settled: number; corrected: number } {
    const r = this.inst.mergeBackfill(tf, bars, now, fillMissing);
    if (tf === this.tf) for (const idx of r.inserted) this.shiftIndices(idx, 1);
    this.invalidate();
    return { healed: r.inserted.length, settled: r.settled, corrected: r.corrected };
  }

  applyTick(tick: Tick, now: number): TickStatus {
    if (!this.inst.series.has(this.tf)) this.inst.get(this.tf);
    const out = this.inst.applyTick(tick, now);
    if (out.status !== 'applied') {
      this.invalidate(DIRTY_OVERLAY);
      return out.status;
    }
    for (const ch of out.changes) {
      if (ch.kind === 'append' && ch.missing > 0) {
        // Every loaded timeframe reports its own holes (the hidden 1m series feeds Bar X-ray on higher timeframes).
        const s = this.inst.get(ch.tf);
        if (s.length > 1) {
          const to = s.t[ch.index];
          this.events.emit('gap', { symbol: this.inst.symbol, timeframe: ch.tf, from: to - ch.missing * s.tf, to, missing: ch.missing });
        }
      }
      if (ch.tf !== this.tf) continue;
      if (ch.kind === 'append') {
        if (this.ts.following) this.ts.rightIndex += 1;
      } else if (ch.kind === 'insert') {
        this.shiftIndices(ch.index, 1);
      }
    }
    this.enforceMemoryCap();
    this.invalidate();
    return out.status;
  }

  /** Bar-level update (for feeds that stream bars instead of ticks). Authoritative for that bar. */
  pushBar(bar: Bar, tf: TimeframeId = this.tf): void {
    const s = this.inst.get(tf);
    const following = this.ts.following;
    const r = s.upsert(bucketStart(bar.time, s.tf), bar.open, Math.max(bar.high, bar.open, bar.close), Math.min(bar.low, bar.open, bar.close), bar.close, bar.volume ?? 0, SRC_LIVE, bar.time, bar.time + s.tf - 1);
    if (tf === this.tf) {
      if (r.kind === 'append' && following) this.ts.rightIndex += 1;
      else if (r.kind === 'insert') this.shiftIndices(r.index, 1);
    }
    this.enforceMemoryCap();
    this.invalidate();
  }

  private enforceMemoryCap(): void {
    for (const [tf, s] of this.inst.series) {
      const extra = s.length - this.opts.maxBars;
      if (extra > 0) {
        const k = s.trimFront(extra);
        if (tf === this.tf) this.shiftIndices(0, -k);
      }
    }
  }

  /** Keep the view on the same bars when bars are inserted (k > 0) or removed (k < 0) at `at`. */
  private shiftIndices(at: number, k: number): void {
    if (at <= this.ts.rightIndex) this.ts.rightIndex += k;
    if (this.crosshair && this.crosshair.index >= at) this.crosshair.index = Math.max(0, this.crosshair.index + k);
    if (this.measure) {
      if (this.measure.a >= at) this.measure.a = Math.max(0, this.measure.a + k);
      if (this.measure.b >= at) this.measure.b = Math.max(0, this.measure.b + k);
    }
    clampView(this.ts, this.plotW, this.series.length);
  }

  // ---------------------------------------------------------------- timeframe

  setTimeframe(tf: TimeframeId): void {
    if (!isTimeframe(tf) || tf === this.tf) return;
    // Context-preserving switch: keep the same moment in the centre of the screen.
    this.pendingCenter = this.ts.following ? NaN : this.centerTime();
    this.tf = tf;
    this.opts.timeframe = tf;
    this.resetInteraction();
    this.priceAuto = true;
    this.manualRange = null;
    this.axisW = MIN_AXIS_W;
    this.loading = false;
    this.loadingOlder = false;
    if (this.series.length) this.restoreCenter();
    else toRealtime(this.ts, 0, this.opts.rightOffset);
    this.events.emit('timeframe', { timeframe: tf });
    this.invalidate();
  }

  private centerTime(): number {
    const s = this.series;
    if (!s.length) return NaN;
    const i = Math.round(xToIndex(this.ts, this.plotW, this.plotW / 2));
    return s.t[Math.max(0, Math.min(s.length - 1, i))];
  }

  private restoreCenter(): void {
    const s = this.series;
    const n = s.length;
    if (Number.isNaN(this.pendingCenter) || n === 0) {
      toRealtime(this.ts, n, this.opts.rightOffset);
    } else {
      const idx = Math.min(n - 1, s.lowerBound(bucketStart(this.pendingCenter, s.tf)));
      this.ts.rightIndex = idx + this.plotW / 2 / this.ts.spacing;
      clampView(this.ts, this.plotW, n);
    }
    this.pendingCenter = NaN;
  }

  /** Called by the host once per frame: asks for data when the view needs it (not before a failure's backoff ends). */
  maybeRequestHistory(now = 0): void {
    if (now < this.historyRetryAt) return;
    const s = this.series;
    const symbol = this.inst.symbol;
    if (s.length === 0) {
      if (!this.loading && this.width > 0) {
        this.loading = true;
        this.invalidate(DIRTY_OVERLAY);
        this.events.emit('requestHistory', { symbol, timeframe: this.tf, before: null, count: this.opts.historyChunk });
      }
      return;
    }
    if (s.exhausted || this.loadingOlder || this.loading) return;
    const leftIndex = xToIndex(this.ts, this.plotW, 0);
    if (leftIndex > Math.min(60, this.opts.historyChunk * 0.2)) return;
    const key = `${this.tf}:${s.t[0]}`;
    if (this.requested.has(key)) return;
    this.requested.add(key);
    this.loadingOlder = true;
    this.invalidate(DIRTY_OVERLAY);
    this.events.emit('requestHistory', { symbol, timeframe: this.tf, before: s.t[0], count: this.opts.historyChunk });
  }

  /** Host reports a failed history request so the spinner clears; the same page can be retried later. */
  historyFailed(before: Time | null, now = 0): void {
    // Back off 1s, 2s, 4s ... 30s so a failing or rate-limited source is not hammered every frame.
    this.historyFailures++;
    this.historyRetryAt = now + Math.min(30_000, 1000 * 2 ** (this.historyFailures - 1));
    if (before === null) this.loading = false;
    else {
      this.loadingOlder = false;
      this.requested.delete(`${this.tf}:${before}`);
    }
    this.invalidate(DIRTY_OVERLAY);
  }

  // ---------------------------------------------------------------- viewport

  private emitViewport(): void {
    const s = this.series;
    if (!s.length) return;
    const a = Math.max(0, Math.min(s.length - 1, Math.ceil(xToIndex(this.ts, this.plotW, 0))));
    const b = Math.max(0, Math.min(s.length - 1, Math.floor(this.ts.rightIndex)));
    this.events.emit('viewport', { from: s.t[a], to: s.t[b], following: this.ts.following, barSpacing: this.ts.spacing });
  }

  pan(dx: number, dy = 0): void {
    if (dx) panBy(this.ts, this.plotW, dx, this.series.length);
    if (dy && !this.priceAuto) this.panPrice(dy);
    this.afterViewportChange();
  }

  zoomAt(x: number, factor: number): void {
    const n = this.series.length;
    // While following live data, zoom around the latest bar so it never slides off screen.
    const anchor = this.ts.following && n ? Math.min(this.plotW, indexToX(this.ts, this.plotW, n - 1)) : x;
    zoomAt(this.ts, this.plotW, anchor, factor, n);
    this.afterViewportChange();
  }

  scrollToRealtime(): void {
    toRealtime(this.ts, this.series.length, this.opts.rightOffset);
    this.afterViewportChange();
  }

  fitContent(): void {
    fitAll(this.ts, this.plotW, this.series.length, this.opts.rightOffset);
    this.afterViewportChange();
  }

  private afterViewportChange(): void {
    if (this.crosshair) this.updateCrosshairIndex();
    this.emitViewport();
    this.invalidate();
  }

  // ---------------------------------------------------------------- price scale

  scalePrice(factor: number): void {
    const r = this.manualRange ?? this.lastRange;
    if (!r || !(factor > 0)) return;
    const mid = (r.min + r.max) / 2;
    const half = ((r.max - r.min) / 2) * factor;
    if (!(half > 0)) return;
    this.manualRange = { min: mid - half, max: mid + half };
    this.priceAuto = false;
    this.invalidate();
  }

  panPrice(dy: number): void {
    const r = this.manualRange;
    if (!r) return;
    const per = (r.max - r.min) / this.plotH;
    this.manualRange = { min: r.min + dy * per, max: r.max + dy * per };
    this.invalidate();
  }

  resetPriceScale(): void {
    this.priceAuto = true;
    this.manualRange = null;
    this.invalidate();
  }

  // ---------------------------------------------------------------- crosshair / measure

  indexAtX(x: number): number {
    const n = this.series.length;
    return Math.max(0, Math.min(n - 1, Math.round(xToIndex(this.ts, this.plotW, x))));
  }

  setCrosshair(x: number, y: number): void {
    const s = this.series;
    if (!s.length) return;
    const index = this.indexAtX(x);
    const changed = !this.crosshair || this.crosshair.index !== index;
    this.crosshair = { x, y, index };
    if (changed) this.events.emit('crosshair', { index, time: s.t[index], bar: s.bar(index) });
    this.invalidate(DIRTY_OVERLAY);
  }

  private updateCrosshairIndex(): void {
    if (this.crosshair) this.crosshair.index = this.indexAtX(this.crosshair.x);
  }

  clearCrosshair(): void {
    if (!this.crosshair) return;
    this.crosshair = null;
    this.events.emit('crosshair', null);
    this.invalidate(DIRTY_OVERLAY);
  }

  beginMeasure(x: number): void {
    if (!this.series.length) return;
    const i = this.indexAtX(x);
    this.measure = { a: i, b: i, dragging: true };
    this.invalidate(DIRTY_OVERLAY);
  }

  updateMeasure(x: number): void {
    if (!this.measure) return;
    this.measure.b = this.indexAtX(x);
    this.invalidate(DIRTY_OVERLAY);
  }

  endMeasure(): void {
    const m = this.measure;
    if (!m) return;
    m.dragging = false;
    if (m.a === m.b) this.measure = null;
    this.events.emit('measure', this.measureStats());
    this.invalidate(DIRTY_OVERLAY);
  }

  clearMeasure(): void {
    if (!this.measure) return;
    this.measure = null;
    this.events.emit('measure', null);
    this.invalidate(DIRTY_OVERLAY);
  }

  measureStats(): RangeStats | null {
    return this.measure ? rangeStats(this.series, this.measure.a, this.measure.b) : null;
  }

  private resetInteraction(): void {
    this.crosshair = null;
    this.measure = null;
  }

  // ---------------------------------------------------------------- indicators

  addIndicator(type: IndicatorType, period: number, color?: string, id?: string): string {
    const realId = id ?? `${type}${period}-${++this.indSeq}`;
    this.removeIndicator(realId);
    const c = color ?? this.theme.palette[this.indicators.length % this.theme.palette.length];
    this.indicators.push({ id: realId, type, period: Math.max(1, Math.floor(period)), color: c });
    this.invalidate();
    return realId;
  }

  removeIndicator(id: string): void {
    const before = this.indicators.length;
    this.indicators = this.indicators.filter((i) => i.id !== id);
    this.indCache.delete(id);
    if (before !== this.indicators.length) this.invalidate();
  }

  indicatorData(): Array<{ spec: IndicatorSpec; data: Float64Array }> {
    const s = this.series;
    return this.indicators.map((spec) => {
      const key = `${this.inst.symbol}:${this.tf}:${s.version}:${s.length}:${spec.type}:${spec.period}`;
      const hit = this.indCache.get(spec.id);
      if (hit && hit.key === key) return { spec, data: hit.data };
      const data = computeIndicator(spec.type, spec.period, s);
      this.indCache.set(spec.id, { key, data });
      return { spec, data };
    });
  }

  // ---------------------------------------------------------------- feed status / x-ray

  setFeedStatus(status: FeedStatus): void {
    this.feed = { ...status };
    if (status.state === 'live' && this.feed.attempt) this.feed.attempt = 0;
    this.invalidate(DIRTY_OVERLAY);
  }

  noteReconnect(): void {
    this.inst.stats.reconnects++;
  }

  /** Finest data available inside bar i: raw ticks if we saw them, else 1-minute closes. */
  intrabar(i: number): IntrabarPath | null {
    const s = this.series;
    if (i < 0 || i >= s.length) return null;
    const t0 = s.t[i];
    const t1 = t0 + s.tf;
    const tape = this.inst.tape.range(t0, t1);
    if (tape.t.length >= 2) return { t0, t1, times: tape.t, prices: tape.p, source: 'ticks' };
    if (this.tf !== '1m') {
      const base = this.inst.series.get('1m');
      if (base && base.length) {
        const a = base.lowerBound(t0);
        const b = base.lowerBound(t1);
        if (b - a >= 2) {
          const times = new Float64Array(b - a + 1);
          const prices = new Float64Array(b - a + 1);
          times[0] = base.t[a];
          prices[0] = base.o[a];
          for (let j = a; j < b; j++) {
            times[j - a + 1] = base.t[j] + base.tf;
            prices[j - a + 1] = base.c[j];
          }
          return { t0, t1, times, prices, source: '1m bars' };
        }
      }
    }
    return null;
  }

  integrity(): IntegrityStats & { gapsVisible: number } {
    const s = this.series;
    let gaps = 0;
    for (let i = 1; i < s.length; i++) if (s.t[i] - s.t[i - 1] > s.tf) gaps++;
    return { ...this.inst.stats, gapsVisible: gaps };
  }

  dispose(): void {
    this.events.clear();
    this.indCache.clear();
    this.requested.clear();
    this.inst = new Instrument(this.inst.symbol, { tickCapacity: 16, dedupeWindow: 64 });
    this.crosshair = null;
    this.measure = null;
  }
}

export { tfMs };
