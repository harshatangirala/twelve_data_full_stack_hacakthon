import type { Bar, Tick, Time, TimeframeId } from './types.ts';
import { Instrument, type IntegrityStats, type TickStatus } from './instrument.ts';
import type { BarSeries } from './bar-series.ts';
import { SRC_BACKFILL, SRC_HISTORY, SRC_LIVE } from './bar-series.ts';
import { bucketStart, isMissingInterval, isTimeframe, tfMs } from './timeframe.ts';
import { clampView, fitAll, panBy, toRealtime, visibleRange, xToIndex, zoomAt, indexToX, type TimeScaleState } from './time-scale.ts';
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
  /** Measure mode switched on or off (toolbar button, M key or API), so a host's button can stay in sync. */
  mode: { measure: boolean };
};

export interface ChartOptions {
  symbol?: string;
  timeframe?: TimeframeId;
  theme?: 'dark' | 'light' | Partial<Theme>;
  timeZone?: TimeZoneMode;
  /** Decimal places, or 'auto' to infer from the data. */
  pricePrecision?: number | 'auto';
  /**
   * candles: filled bodies, colour = close vs open.
   * hollow: colour = close vs the previous close (did price rise since the last bar?), body hollow when close >= open
   * (buyers won the bar), filled when close < open. Two facts per candle instead of one, at no extra width.
   * line: closes only.
   */
  chartType?: 'candles' | 'hollow' | 'line';
  barSpacing?: number;
  /** Empty bars kept to the right of the latest bar while following live data. */
  rightOffset?: number;
  volume?: boolean;
  gapMarkers?: boolean;
  /** Bar X-ray, the price path inside one bar. true: follows the crosshair. 'click': only for a bar the user clicks or taps. */
  xray?: boolean | 'click';
  /** false: draw no result card on the chart; the host shows the figures from the 'measure' event. */
  measureCard?: boolean;
  watermark?: boolean;
  /** Bars requested per history page. */
  historyChunk?: number;
  /** Memory cap per timeframe; the oldest bars are dropped beyond it. */
  maxBars?: number;
  /** Short provenance label shown in the legend, e.g. "Twelve Data". */
  sourceLabel?: string;
  /** The market trades around the clock (crypto): every absent interval is a gap, none is a session break. */
  continuous?: boolean;
}

export interface ResolvedOptions {
  symbol: string;
  timeframe: TimeframeId;
  theme: 'dark' | 'light' | Partial<Theme>;
  timeZone: TimeZoneMode;
  pricePrecision: number | 'auto';
  chartType: 'candles' | 'hollow' | 'line';
  barSpacing: number;
  rightOffset: number;
  volume: boolean;
  gapMarkers: boolean;
  xray: boolean | 'click';
  measureCard: boolean;
  watermark: boolean;
  historyChunk: number;
  maxBars: number;
  sourceLabel: string;
  continuous: boolean;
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
    measureCard: true,
    watermark: true,
    historyChunk: 500,
    maxBars: 50_000,
    sourceLabel: '',
    continuous: false,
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
  /** Prices the two ends are snapped to (open, high, low or close of their bar). Absent: whole bars, open to close. */
  pa?: number;
  pb?: number;
}

export interface IntrabarPath {
  t0: Time;
  t1: Time;
  /** Line through the bar: sampled prices, or the open followed by each minute's close. */
  times: Float64Array;
  prices: Float64Array;
  source: 'ticks' | '1m bars';
  /** One-minute bars only: each minute's start, high and low (drawn as small wicks). */
  minutes?: { t: Float64Array; h: Float64Array; l: Float64Array };
  /** The source covers the whole bar and its extremes equal the bar's own high and low. */
  complete: boolean;
  /**
   * Which extreme came first, only when the evidence settles it: complete one-minute bars with the high and the low
   * in different minutes, or a complete sample of received prices. Otherwise 'unknown', with the reason.
   */
  order: 'high-first' | 'low-first' | 'unknown';
  reason: string;
  /** Where the high and the low sit: the minute start (1m bars) or the sample time (ticks). */
  highAt: Time;
  lowAt: Time;
  /** Highest and lowest value in the source (equal to the bar's own when complete). */
  high: number;
  low: number;
  samples: number;
}

/**
 * What the chart shows, as plain JSON: for an AI agent, a test harness or a screen reader. Summaries of the visible
 * window, never the raw series (a few bars at most). Times are epoch ms plus ISO strings in UTC.
 */
/** One expected one-minute bucket inside a bar, and what we hold for it. */
export interface MinuteEvidence {
  t: Time;
  status: 'official' | 'provisional' | 'missing';
  /** Set only when complete official minutes settle which extreme came first. */
  mark?: 'H' | 'L';
}

export interface ChartDescription {
  symbol: string;
  timeframe: TimeframeId;
  chartType: string;
  view: { from: string; to: string; bars: number; following: boolean } | null;
  last: { time: string; open: number; high: number; low: number; close: number; changePct: number; forming: boolean } | null;
  visible: { changePct: number; high: number; low: number; maxDrawdownPct: number; maxRunUpPct: number; efficiency: number } | null;
  selection: { from: string; to: string; bars: number; changePct: number; maxDrawdownPct: number; maxRunUpPct: number; efficiency: number; realizedVolPct: number | null } | null;
  hover: { time: string; open: number; high: number; low: number; close: number; xray: { order: string; reason: string; source: string } | null; settledFrom: number[] | null; evidence: Array<{ time: string; status: string; mark: string | null }> | null } | null;
  indicators: Array<{ type: string; period: number; value: number | null }>;
  feed: { state: FeedState; secondsSinceLastPrice: number | null; message: string | null };
  integrity: { gapsOnScreen: number; gapsDetected: number; barsHealed: number; barsSettled: number; liveBarsCorrected: number; duplicatesDropped: number; outOfOrder: number; reconnects: number };
  /** Plain-language facts worth knowing before reading the numbers. */
  notes: string[];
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
  /** The clicked bar (by open time) while xray is 'click', and where it was clicked. */
  pinned: { time: number; y: number } | null = null;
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
    if (this.opts.xray !== 'click') this.pinned = null;
    if (o.symbol !== undefined && o.symbol !== prevSymbol) this.setSymbol(o.symbol);
    if (o.timeframe !== undefined && this.opts.timeframe !== prevTf) this.setTimeframe(this.opts.timeframe);
    if (o.barSpacing !== undefined) {
      this.ts.spacing = this.opts.barSpacing;
      if (this.ts.following) toRealtime(this.ts, this.series.length, this.opts.rightOffset);
      clampView(this.ts, this.plotW, this.series.length);
    }
    this.invalidate();
  }

  setSize(width: number, height: number, dpr: number): void {
    this.width = Math.max(0, width);
    this.height = Math.max(0, height);
    this.dpr = dpr > 0 ? dpr : 1;
    // Right-anchored: the latest bars stay put while the plot grows or shrinks on the left.
    clampView(this.ts, this.plotW, this.series.length);
    if (this.crosshair && (this.crosshair.x > this.plotW || this.crosshair.y > this.plotH)) this.clearCrosshair();
    this.updateCrosshairIndex();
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
    // A new instrument has its own price level: a manual scale from the previous one would show an empty plot.
    this.priceAuto = true;
    this.manualRange = null;
    this.lastRange = null;
    this.axisW = MIN_AXIS_W;
    toRealtime(this.ts, 0, this.opts.rightOffset);
    this.invalidate();
  }

  /**
   * Replace a timeframe's bars. Live bars newer than the history are kept. An empty answer for the active timeframe
   * is treated like a failure (backed off), so a source with no data is not asked again every frame.
   */
  setHistory(bars: readonly Bar[], tf: TimeframeId = this.tf, formingLast = true, now = NaN): void {
    // A reload of what is already on screen must not move a panned view or a selection: remember them by time.
    let anchor: { t: number; off: number; a: number; b: number } | null = null;
    if (tf === this.tf && this.series.length && Number.isNaN(this.pendingCenter)) {
      const s = this.series;
      const i = Math.max(0, Math.min(s.length - 1, Math.floor(this.ts.rightIndex)));
      const m = this.measure;
      anchor = { t: s.t[i], off: this.ts.following ? NaN : this.ts.rightIndex - i, a: m ? s.t[m.a] : NaN, b: m ? s.t[m.b] : NaN };
    }
    const n = this.inst.setHistory(tf, bars, formingLast, now);
    if (tf === this.tf) {
      this.loading = false;
      this.loadingOlder = false;
      this.requested.clear();
      this.axisW = MIN_AXIS_W;
      if (n === 0) {
        this.historyFailures++;
        this.historyRetryAt = (Number.isFinite(now) ? now : 0) + Math.min(30_000, 1000 * 2 ** (this.historyFailures - 1));
      } else {
        this.historyFailures = 0;
        this.historyRetryAt = 0;
      }
      this.restoreCenter();
      if (anchor && n) {
        const s = this.series;
        const at = (t: number): number => Math.min(s.length - 1, s.lowerBound(t));
        if (!Number.isNaN(anchor.off)) {
          this.ts.following = false;
          this.ts.rightIndex = at(anchor.t) + anchor.off;
          clampView(this.ts, this.plotW, s.length);
        }
        if (this.measure) this.measure = { ...this.measure, a: at(anchor.a), b: at(anchor.b) };
        this.updateCrosshairIndex();
      }
    }
    this.enforceMemoryCap();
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
    this.enforceMemoryCap();
    this.invalidate();
    return k;
  }

  /** Re-fetched bars after a reconnect or a detected gap. Returns bars replaced. */
  applyBackfill(bars: readonly Bar[], tf: TimeframeId, now: Time, fillMissing = true): { healed: number; settled: number; corrected: number } {
    const r = this.inst.mergeBackfill(tf, bars, now, fillMissing);
    if (tf === this.tf) for (const idx of r.inserted) this.shiftIndices(idx, 1);
    this.enforceMemoryCap();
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
      if (ch.kind === 'append' && ch.missing > 0 && !isMissingInterval((ch.missing + 1) * tfMs(ch.tf), tfMs(ch.tf), this.opts.continuous)) {
        this.inst.stats.gapsDetected--; // a market closure, not a hole in the feed
      } else if (ch.kind === 'append' && ch.missing > 0) {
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
    // A stationary cursor points at whatever bar is now under it.
    this.updateCrosshairIndex();
    this.invalidate();
    return out.status;
  }

  /** Bar-level update (for feeds that stream bars instead of ticks). Authoritative for that bar. */
  pushBar(bar: Bar, tf: TimeframeId = this.tf): void {
    if (!bar || ![bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) return;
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

  /** Hard cap on every ingestion path (ticks, bars, history, paging, backfill). Paging stops at the cap. */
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
    if (s.exhausted || this.loadingOlder || this.loading || s.length >= this.opts.maxBars) return;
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
  historyFailed(before: Time | null, now = 0, tf: TimeframeId = this.tf): void {
    // Release exactly the request that failed, even if another timeframe is on screen by now.
    if (before !== null) this.requested.delete(`${tf}:${before}`);
    if (tf !== this.tf) return;
    // Back off 1s, 2s, 4s ... 30s so a failing or rate-limited source is not hammered every frame.
    this.historyFailures++;
    this.historyRetryAt = now + Math.min(30_000, 1000 * 2 ** (this.historyFailures - 1));
    if (before === null) this.loading = false;
    else this.loadingOlder = false;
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

  /** Back to the default view: live edge, default zoom, automatic price scale, no crosshair or selection. */
  resetView(): void {
    this.ts.spacing = this.opts.barSpacing;
    this.clearSelection();
    this.priceAuto = true;
    this.manualRange = null;
    this.axisW = MIN_AXIS_W;
    this.scrollToRealtime();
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
    if (this.crosshair && this.series.length) this.crosshair.index = this.indexAtX(this.crosshair.x);
  }

  setMeasureMode(on: boolean): void {
    if (this.measureMode === on) return;
    this.measureMode = on;
    if (!on) this.clearMeasure();
    this.events.emit('mode', { measure: on });
    this.invalidate(DIRTY_OVERLAY);
  }

  clearCrosshair(): void {
    if (!this.crosshair) return;
    this.crosshair = null;
    this.events.emit('crosshair', null);
    this.invalidate(DIRTY_OVERLAY);
  }

  /** A click or tap on a bar. Opens its X-ray; the same bar again closes it. One card at a time: a measurement is dropped. */
  select(x: number, y: number): void {
    const s = this.series;
    if (this.opts.xray !== 'click' || !s.length) return;
    const time = s.t[this.indexAtX(x)];
    const same = this.pinned?.time === time;
    this.clearMeasure();
    this.pinned = same ? null : { time, y };
    this.invalidate(DIRTY_OVERLAY);
  }

  /** Position of the clicked bar in the active series, or -1. */
  pinnedIndex(): number {
    if (!this.pinned) return -1;
    const s = this.series;
    const i = s.lowerBound(this.pinned.time);
    return i < s.length && s.t[i] === this.pinned.time ? i : -1;
  }

  clearPinned(): void {
    if (!this.pinned) return;
    this.pinned = null;
    this.invalidate(DIRTY_OVERLAY);
  }

  /** Drop everything the user has selected: crosshair, clicked bar and measurement. */
  clearSelection(): void {
    this.clearCrosshair();
    this.clearPinned();
    this.clearMeasure();
  }

  /** The open, high, low or close of bar `i` closest to `price` (line charts have only the close). */
  private snap(i: number, price: number): number {
    const b = this.series.bar(i);
    const all = this.opts.chartType === 'line' ? [b.close] : [b.open, b.high, b.low, b.close];
    return all.reduce((best, p) => (Math.abs(p - price) < Math.abs(best - price) ? p : best));
  }

  /** Pick up one end of an existing measurement to move it; the other end stays where it is. */
  grabMeasure(end: 'a' | 'b'): void {
    const m = this.measure;
    if (!m) return;
    this.measure = end === 'b' ? { ...m, dragging: true } : { a: m.b, b: m.a, pa: m.pb, pb: m.pa, dragging: true };
    this.invalidate(DIRTY_OVERLAY);
  }

  beginMeasure(x: number, price?: number): void {
    if (!this.series.length) return;
    this.pinned = null;
    const i = this.indexAtX(x);
    const p = price === undefined ? undefined : this.snap(i, price);
    this.measure = { a: i, b: i, pa: p, pb: p, dragging: true };
    this.invalidate(DIRTY_OVERLAY);
  }

  updateMeasure(x: number, price?: number): void {
    if (!this.measure) return;
    this.measure.b = this.indexAtX(x);
    if (price !== undefined && this.measure.pa !== undefined) this.measure.pb = this.snap(this.measure.b, price);
    this.events.emit('measure', this.measureStats()); // live figures while the finger moves
    this.invalidate(DIRTY_OVERLAY);
  }

  endMeasure(): void {
    const m = this.measure;
    if (!m) return;
    m.dragging = false;
    if (m.a === m.b && m.pa === m.pb) this.measure = null; // a plain click, not a measurement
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
    const m = this.measure;
    if (!m) return null;
    const st = rangeStats(this.series, m.a, m.b);
    if (!st || m.pa === undefined || m.pb === undefined) return st;
    // Snapped ends: the change is between the two chosen prices. The other figures still describe the whole bars.
    const [open, close] = m.a <= m.b ? [m.pa, m.pb] : [m.pb, m.pa];
    return { ...st, open, close, change: close - open, changePct: open ? (close - open) / open : 0 };
  }

  private resetInteraction(): void {
    this.crosshair = null;
    this.pinned = null;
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

  /**
   * What we know about the path inside bar i, and how sure we can be.
   * Preference: complete one-minute bars (provider aggregates, every minute present) > prices received live >
   * partial one-minute bars. The order of the extremes is only claimed when the evidence settles it.
   */
  intrabarEvidence(i: number): MinuteEvidence[] | null {
    const s = this.series;
    const base = this.inst.series.get('1m');
    if (i < 0 || i >= s.length || !base || !base.length) return null;
    const n = Math.round(s.tf / base.tf);
    if (n < 2 || n > 15) return null; // more cells than that are unreadable
    const path = this.intrabar(i);
    const proven = !!path && path.source === '1m bars' && path.complete && path.order !== 'unknown';
    const out: MinuteEvidence[] = [];
    for (let j = 0; j < n; j++) {
      const t = s.t[i] + j * base.tf;
      const q = base.indexOf(t);
      const cell: MinuteEvidence = { t, status: q < 0 ? 'missing' : base.src[q] === SRC_HISTORY || base.src[q] === SRC_BACKFILL ? 'official' : 'provisional' };
      if (proven && t === path.highAt) cell.mark = 'H';
      if (proven && t === path.lowAt) cell.mark = 'L';
      out.push(cell);
    }
    return out;
  }

  intrabar(i: number): IntrabarPath | null {
    const s = this.series;
    if (i < 0 || i >= s.length) return null;
    const t0 = s.t[i];
    const t1 = t0 + s.tf;
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.abs(b) * 1e-9;
    let minutes: IntrabarPath | null = null;
    if (this.tf !== '1m') {
      const base = this.inst.series.get('1m');
      if (base && base.length) {
        const a = base.lowerBound(t0);
        const b = base.lowerBound(t1);
        const k = b - a;
        if (k >= 2) {
          const times = new Float64Array(k + 1);
          const prices = new Float64Array(k + 1);
          const mt = new Float64Array(k);
          const mh = new Float64Array(k);
          const ml = new Float64Array(k);
          times[0] = base.t[a];
          prices[0] = base.o[a];
          let hj = 0;
          let lj = 0;
          let aligned = true;
          let official = true;
          for (let j = 0; j < k; j++) {
            const q = a + j;
            if (base.t[q] !== t0 + j * base.tf) aligned = false;
            if (base.src[q] !== SRC_HISTORY && base.src[q] !== SRC_BACKFILL) official = false;
            times[j + 1] = base.t[q] + base.tf;
            prices[j + 1] = base.c[q];
            mt[j] = base.t[q];
            mh[j] = base.h[q];
            ml[j] = base.l[q];
            if (mh[j] > mh[hj]) hj = j;
            if (ml[j] < ml[lj]) lj = j;
          }
          const full = k === Math.round(s.tf / base.tf);
          const matches = near(mh[hj], s.h[i]) && near(ml[lj], s.l[i]);
          const complete = full && aligned && official && matches;
          let order: IntrabarPath['order'] = 'unknown';
          let reason: string;
          if (!full) reason = `${k} of ${Math.round(s.tf / base.tf)} minutes loaded`;
          else if (!aligned) reason = 'minutes do not line up with this bar';
          else if (!official) reason = 'some minutes are not official yet';
          else if (!matches) reason = 'minute bars disagree with this bar';
          else if (hj === lj) reason = 'high and low in the same minute';
          else {
            order = hj < lj ? 'high-first' : 'low-first';
            reason = 'from one-minute bars';
          }
          minutes = { t0, t1, times, prices, source: '1m bars', minutes: { t: mt, h: mh, l: ml }, complete, order, reason, highAt: mt[hj], lowAt: mt[lj], high: mh[hj], low: ml[lj], samples: k };
          if (complete) return minutes;
        }
      }
    }
    const tape = this.inst.tape.range(t0, t1);
    const m = tape.t.length;
    if (m >= 2) {
      let hk = 0;
      let lk = 0;
      for (let k = 1; k < m; k++) {
        if (tape.p[k] > tape.p[hk]) hk = k;
        if (tape.p[k] < tape.p[lk]) lk = k;
      }
      const covers = tape.t[0] - t0 <= s.tf * 0.05;
      const matches = near(tape.p[hk], s.h[i]) && near(tape.p[lk], s.l[i]);
      const complete = covers && matches;
      let order: IntrabarPath['order'] = 'unknown';
      let reason: string;
      if (!covers) reason = 'chart opened inside this bar';
      else if (!matches) reason = 'bar extremes not in the received prices';
      else if (tape.late) reason = 'a price arrived late';
      else if (hk === lk) reason = 'flat';
      else {
        order = hk < lk ? 'high-first' : 'low-first';
        reason = 'sampled prices, in arrival order';
      }
      return { t0, t1, times: tape.t, prices: tape.p, source: 'ticks', complete: complete && !tape.late, order, reason, highAt: tape.t[hk], lowAt: tape.t[lk], high: tape.p[hk], low: tape.p[lk], samples: m };
    }
    return minutes;
  }

  /** Missing intervals inside the visible window, by the same rule the renderer uses for its seams. */
  integrity(): IntegrityStats & { gapsVisible: number } {
    const s = this.series;
    let gaps = 0;
    const vis = visibleRange(this.ts, this.plotW, s.length);
    if (vis) for (let i = Math.max(1, vis[0]); i <= vis[1]; i++) if (isMissingInterval(s.t[i] - s.t[i - 1], s.tf, this.opts.continuous)) gaps++;
    return { ...this.inst.stats, gapsVisible: gaps };
  }
  /** A JSON-safe description of the current view (see ChartDescription). */
  describe(now: number): ChartDescription {
    const s = this.series;
    const n = s.length;
    const iso = (t: number): string => new Date(t).toISOString();
    const r4 = (x: number): number => Math.round(x * 1e6) / 1e6;
    const vis = n ? visibleRange(this.ts, this.plotW, n) : null;
    const a = vis ? Math.max(0, Math.ceil(xToIndex(this.ts, this.plotW, 0))) : 0;
    const b = vis ? Math.min(n - 1, Math.floor(this.ts.rightIndex)) : -1;
    const st = this.inst.stats;
    const g = this.integrity();
    const vs = b >= a && n ? rangeStats(s, a, b) : null;
    const ms = this.measureStats();
    let hover: ChartDescription['hover'] = null;
    const clicked = this.pinnedIndex();
    if ((clicked >= 0 || this.crosshair) && n) {
      // A clicked bar outranks the crosshair: it is what the user chose to look at.
      const i = clicked >= 0 ? clicked : Math.max(0, Math.min(n - 1, this.crosshair!.index));
      const p = this.intrabar(i);
      const fix = this.inst.corrections.get(this.tf)?.get(s.t[i]);
      hover = {
        time: iso(s.t[i]), open: s.o[i], high: s.h[i], low: s.l[i], close: s.c[i],
        xray: p ? { order: p.order, reason: p.reason, source: `${p.samples} ${p.source === 'ticks' ? 'live prices' : 'one-minute bars'}${p.complete ? '' : ' (partial)'}` } : null,
        settledFrom: fix ? [...fix] : null,
        evidence: this.intrabarEvidence(i)?.map((c) => ({ time: iso(c.t), status: c.status, mark: c.mark ?? null })) ?? null,
      };
    }
    const notes: string[] = [];
    if (g.gapsVisible) notes.push(`${g.gapsVisible} missing interval${g.gapsVisible === 1 ? '' : 's'} on screen, shown as seams, not filled`);
    if (n && s.src[n - 1] !== 0 && s.src[n - 1] !== 3) notes.push('the last bar is provisional: built from live prices until the provider publishes the official bar');
    if (st.correctedBars) notes.push(`${st.correctedBars} live bar${st.correctedBars === 1 ? ' was' : 's were'} corrected by the official aggregate`);
    if (!this.opts.continuous) notes.push('session market: absences longer than 2 hours are treated as closures, not gaps');
    if (ms) notes.push('drawdown and run-up are lower bounds: inside one bar only open, then high/low, then close is known');
    const age = st.lastTickAt ? (now - st.lastTickAt) / 1000 : null;
    return {
      symbol: this.inst.symbol,
      timeframe: this.tf,
      chartType: this.opts.chartType,
      view: b >= a && n ? { from: iso(s.t[a]), to: iso(s.t[b] + s.tf), bars: b - a + 1, following: this.ts.following } : null,
      last: n ? { time: iso(s.t[n - 1]), open: s.o[n - 1], high: s.h[n - 1], low: s.l[n - 1], close: s.c[n - 1], changePct: n > 1 && s.c[n - 2] ? r4((s.c[n - 1] - s.c[n - 2]) / s.c[n - 2]) : 0, forming: s.src[n - 1] === 1 || s.src[n - 1] === 2 } : null,
      visible: vs ? { changePct: r4(vs.changePct), high: vs.high, low: vs.low, maxDrawdownPct: r4(vs.maxDrawdownPct), maxRunUpPct: r4(vs.maxRunUpPct), efficiency: r4(vs.efficiency) } : null,
      selection: ms ? { from: iso(ms.from), to: iso(ms.to), bars: ms.bars, changePct: r4(ms.changePct), maxDrawdownPct: r4(ms.maxDrawdownPct), maxRunUpPct: r4(ms.maxRunUpPct), efficiency: r4(ms.efficiency), realizedVolPct: Number.isFinite(ms.realizedVolPct) ? r4(ms.realizedVolPct) : null } : null,
      hover,
      indicators: this.indicatorData().map(({ spec, data }) => ({ type: spec.type, period: spec.period, value: n && data[n - 1] === data[n - 1] ? Number(data[n - 1].toPrecision(10)) : null })),
      feed: { state: this.feed.state, secondsSinceLastPrice: age === null ? null : Math.round(age * 10) / 10, message: this.feed.message ?? null },
      integrity: {
        gapsOnScreen: g.gapsVisible, gapsDetected: st.gapsDetected, barsHealed: st.backfilledBars, barsSettled: st.settledBars,
        liveBarsCorrected: st.correctedBars, duplicatesDropped: st.duplicates, outOfOrder: st.outOfOrder, reconnects: st.reconnects,
      },
      notes,
    };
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
