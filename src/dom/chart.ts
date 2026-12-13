import type { Bar, Tick, Time, TimeframeId } from '../core/types.ts';
import type { HitRegion, Measure } from '../core/display-list.ts';
import { ChartModel, DIRTY_ALL, DIRTY_MAIN, DIRTY_OVERLAY, type ChartDescription, type ChartEvents, type ChartOptions, type FeedStatus } from '../core/model.ts';
import { computeView, buildMain, buildOverlay, xOf, yOf, type View } from '../core/frame.ts';
import { yToPrice } from '../core/price-scale.ts';
import type { IntegrityStats, TickStatus } from '../core/instrument.ts';
import type { RangeStats } from '../core/range-stats.ts';
import { rangeStats } from '../core/range-stats.ts';
import type { IndicatorType } from '../core/indicators.ts';
import { CanvasLayer } from '../render/canvas-layer.ts';
import { Disposer } from './disposer.ts';
import { attachInput } from './input.ts';

export interface CreateChartOptions extends ChartOptions {
  /** CSS touch-action on the chart surface. 'none' (default) gives the chart every gesture; 'pan-y' lets pages scroll vertically. */
  touchAction?: 'none' | 'pan-y';
}

export interface BackfillResult {
  /** Bars that were missing and are now present. */
  healed: number;
  /** Closed live bars replaced by the authoritative aggregate. */
  settled: number;
  /** Settled bars whose OHLC differed from what live ticks had built. */
  corrected: number;
}

export interface RenderStats {
  frames: number;
  lastFrameMs: number;
  avgFrameMs: number;
  /** Time from a pushTick() call to the end of the frame that painted it (moving average). */
  tickToPaintMs: number;
  visibleBars: number;
  totalBars: number;
}

export interface ChartApi {
  /** Replace the bars of a timeframe (default: the active one). Any order; validated and de-duplicated. */
  setHistory(bars: readonly Bar[], opts?: { timeframe?: TimeframeId; formingLast?: boolean }): void;
  /** Older bars for infinite scroll. The view stays on the same bars. */
  prependHistory(bars: readonly Bar[], opts?: { timeframe?: TimeframeId; exhausted?: boolean }): number;
  /**
   * Authoritative bars for a range already on screen: after a gap, after a reconnect, or as a settlement pass.
   * Missing closed bars are inserted (healed) unless `fillMissing: false`, existing closed bars are replaced (settled),
   * the forming bar only widens.
   */
  applyBackfill(bars: readonly Bar[], opts?: { timeframe?: TimeframeId; fillMissing?: boolean }): BackfillResult;
  /** One live event. Out-of-order, duplicate and late ticks are handled by explicit rules. */
  pushTick(tick: Tick): TickStatus;
  /** Bar-level live update (for feeds that stream bars). */
  pushBar(bar: Bar, opts?: { timeframe?: TimeframeId }): void;
  setTimeframe(tf: TimeframeId): void;
  getTimeframe(): TimeframeId;
  setSymbol(symbol: string): void;
  setOptions(opts: ChartOptions): void;
  setFeedStatus(status: FeedStatus): void;
  /** Count a reconnect in the integrity statistics. */
  noteReconnect(): void;
  historyFailed(before: Time | null, opts?: { timeframe?: TimeframeId }): void;
  addIndicator(type: IndicatorType, period: number, color?: string): string;
  removeIndicator(id: string): void;
  /** Drop the crosshair, the clicked bar and any measurement. */
  clearSelection(): void;
  setMeasureMode(on: boolean): void;
  /** Explicit size in CSS px. Without arguments, re-reads the container size. */
  resize(width?: number, height?: number): void;
  fitContent(): void;
  scrollToRealtime(): void;
  /** Live edge, default zoom, automatic price scale, no crosshair or selection. */
  resetView(): void;
  getVisibleRange(): { from: Time; to: Time } | null;
  getRangeStats(from: Time, to: Time): RangeStats | null;
  getIntegrity(): IntegrityStats & { gapsVisible: number };
  getStats(): RenderStats;
  /** Copies of bars with open time in [from, to] (never the internal arrays). Default: the active timeframe. */
  getBars(from?: Time, to?: Time, opts?: { timeframe?: TimeframeId }): Bar[];
  /**
   * What is on screen, as plain JSON (visible window summary, selection, hovered bar with its X-ray verdict,
   * integrity, feed state, plain-language notes). Made for AI agents and test harnesses: no pixels, no raw series.
   */
  describe(): ChartDescription | null;
  on<K extends keyof ChartEvents>(event: K, fn: (payload: ChartEvents[K]) => void): () => void;
  destroy(): void;
  readonly destroyed: boolean;
}

/**
 * Mount a chart into any element. Framework-free; the element only needs a size.
 * All browser resources are tracked by one Disposer, released by destroy().
 */
export function createChart(container: HTMLElement, options: CreateChartOptions = {}): ChartApi {
  if (!container || typeof container.appendChild !== 'function') throw new TypeError('createChart: container must be an HTMLElement');
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new Error('createChart: container is not attached to a window');

  const d = new Disposer();
  const model = new ChartModel(options);
  const fonts = () => ({ ui: model.theme.fontFamily, mono: model.theme.monoFamily });

  const root = doc.createElement('div');
  root.className = 'tickframe';
  root.tabIndex = 0;
  root.setAttribute('role', 'application');
  root.setAttribute('aria-label', `${model.opts.symbol} price chart. Arrow keys pan, plus and minus zoom, M measures.`);
  Object.assign(root.style, {
    position: 'relative', width: '100%', height: '100%', overflow: 'hidden', outline: 'none',
    touchAction: options.touchAction ?? 'none', userSelect: 'none', webkitUserSelect: 'none', cursor: 'crosshair',
  });
  (root.style as unknown as Record<string, string>).webkitTapHighlightColor = 'transparent';
  const main = new CanvasLayer(doc, fonts());
  const overlay = new CanvasLayer(doc, fonts());
  root.append(main.canvas, overlay.canvas);
  container.appendChild(root);
  d.add(() => {
    main.release();
    overlay.release();
    root.remove();
  });

  let view: View | null = null;
  let hits: HitRegion[] = [];
  let raf = 0;
  let destroyed = false;
  let explicitSize: { w: number; h: number } | null = null;
  const stats: RenderStats = { frames: 0, lastFrameMs: 0, avgFrameMs: 0, tickToPaintMs: 0, visibleBars: 0, totalBars: 0 };
  let pendingTickAt = 0;
  const measure: Measure = (text, size, weight, mono) => main.measure(text, size, weight, mono);

  // Data requests wait one microtask so a host can subscribe with chart.on() right after createChart().
  let ready = false;
  const render = (): void => {
    if (destroyed) return;
    if (ready) model.maybeRequestHistory(Date.now());
    const mask = model.dirty;
    if (!mask || model.width <= 0 || model.height <= 0) return;
    model.dirty = 0;
    const t0 = performance.now();
    if (mask & DIRTY_MAIN || !view) {
      view = computeView(model, measure);
      main.draw(buildMain(model, view));
    }
    const ov = buildOverlay(model, view, Date.now(), measure);
    hits = ov.hits;
    overlay.draw(ov.cmds);
    const t1 = performance.now();
    stats.frames++;
    stats.lastFrameMs = t1 - t0;
    stats.avgFrameMs = stats.avgFrameMs ? stats.avgFrameMs * 0.9 + stats.lastFrameMs * 0.1 : stats.lastFrameMs;
    stats.visibleBars = view.to >= view.from ? view.to - view.from + 1 : 0;
    stats.totalBars = model.series.length;
    if (pendingTickAt) {
      const lat = t1 - pendingTickAt;
      stats.tickToPaintMs = stats.tickToPaintMs ? stats.tickToPaintMs * 0.8 + lat * 0.2 : lat;
      pendingTickAt = 0;
    }
  };

  const schedule = (): void => {
    if (destroyed || raf) return;
    raf = win.requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  };
  d.add(() => {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
  });

  // ---- sizing: draw synchronously inside the resize callback, before paint, so there is no blank frame.
  const applySize = (force = false): void => {
    if (destroyed) return;
    let w: number;
    let h: number;
    if (explicitSize) {
      w = explicitSize.w;
      h = explicitSize.h;
    } else {
      const r = root.getBoundingClientRect();
      w = Math.floor(r.width);
      h = Math.floor(r.height);
    }
    const dpr = win.devicePixelRatio || 1;
    if (!force && w === model.width && h === model.height && dpr === model.dpr) return;
    model.setSize(w, h, dpr);
    main.resize(w, h, dpr);
    overlay.resize(w, h, dpr);
    model.invalidate(DIRTY_ALL);
    render();
  };
  if (typeof win.ResizeObserver === 'function') {
    const ro = new win.ResizeObserver(() => applySize());
    ro.observe(root);
    d.add(() => ro.disconnect());
  } else {
    d.listen(win, 'resize', () => applySize());
  }
  // Device-pixel-ratio changes (window dragged to another monitor, browser zoom).
  let mq: MediaQueryList | null = null;
  const onDpr = (): void => {
    watchDpr();
    applySize(true);
  };
  const watchDpr = (): void => {
    mq?.removeEventListener('change', onDpr);
    mq = typeof win.matchMedia === 'function' ? win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`) : null;
    mq?.addEventListener('change', onDpr);
  };
  watchDpr();
  d.add(() => mq?.removeEventListener('change', onDpr));

  // Status badge ages and the bar-close countdown: overlay-only redraw once a second.
  // It also wakes the chart so a history request can be retried once its backoff has passed.
  const ticker = win.setInterval(() => {
    if (model.feed.state !== 'idle' || model.series.length) model.invalidate(DIRTY_OVERLAY);
    schedule();
  }, 1000);
  d.add(() => win.clearInterval(ticker));

  attachInput(
    root,
    {
      regions: () => (view ? { plot: view.plot, priceAxis: view.priceAxis, timeAxis: view.timeAxis } : null),
      hits: () => hits,
      tap: (id) => {
        if (id === 'go-live') model.scrollToRealtime();
        else if (id === 'measure-close') model.clearMeasure();
        else if (id === 'xray-close') model.clearSelection();
        schedule();
      },
      pan: (dx, dy) => {
        model.pan(dx, dy);
        schedule();
      },
      zoom: (x, f) => {
        model.zoomAt(x, f);
        schedule();
      },
      crosshair: (x, y) => {
        model.setCrosshair(x, y);
        schedule();
      },
      clearCrosshair: () => {
        model.clearCrosshair();
        schedule();
      },
      select: (x, y) => {
        model.select(x, y);
        schedule();
      },
      clearSelection: () => {
        model.clearSelection();
        schedule();
      },
      measureStart: (x, y) => {
        // Press on an end of the current measurement to move it; anywhere else starts a new one.
        const st = model.measureStats();
        const m = model.measure;
        if (st && m && view) {
          const near = (i: number, p: number): number => Math.hypot(xOf(view!, i) - x, yOf(view!, p) - y);
          const first = near(st.fromIndex, st.open);
          const second = near(st.toIndex, st.close);
          if (Math.min(first, second) <= 28) {
            const aIsFirst = m.a <= m.b;
            model.grabMeasure((first <= second) === aIsFirst ? 'a' : 'b');
            schedule();
            return;
          }
        }
        model.beginMeasure(x, view ? yToPrice(y, view.range, view.plot.y, view.plot.h) : undefined);
        schedule();
      },
      measureMove: (x, y) => {
        model.updateMeasure(x, view ? yToPrice(y, view.range, view.plot.y, view.plot.h) : undefined);
        schedule();
      },
      measureEnd: () => {
        model.endMeasure();
        schedule();
      },
      measureClear: () => {
        model.clearMeasure();
        schedule();
      },
      measureMode: () => model.measureMode,
      toggleMeasureMode: () => {
        model.setMeasureMode(!model.measureMode);
        schedule();
      },
      priceScale: (f) => {
        model.scalePrice(f);
        schedule();
      },
      priceReset: () => {
        model.resetPriceScale();
        schedule();
      },
      goLive: () => {
        model.scrollToRealtime();
        schedule();
      },
      fit: () => {
        model.fitContent();
        schedule();
      },
      schedule,
    },
    d,
    win,
  );

  applySize(true);
  void Promise.resolve().then(() => {
    ready = true;
    schedule();
  });

  const live = (): boolean => !destroyed;

  const api: ChartApi = {
    setHistory(bars, opts) {
      if (!live()) return;
      model.setHistory(bars, opts?.timeframe ?? model.tf, opts?.formingLast ?? true, Date.now());
      schedule();
    },
    prependHistory(bars, opts) {
      if (!live()) return 0;
      const k = model.prependHistory(bars, opts?.timeframe ?? model.tf, opts?.exhausted ?? false);
      schedule();
      return k;
    },
    applyBackfill(bars, opts) {
      if (!live()) return { healed: 0, settled: 0, corrected: 0 };
      const k = model.applyBackfill(bars, opts?.timeframe ?? model.tf, Date.now(), opts?.fillMissing ?? true);
      schedule();
      return k;
    },
    pushTick(tick) {
      if (!live()) return 'invalid';
      const st = model.applyTick(tick, Date.now());
      if (st === 'applied' && !pendingTickAt) pendingTickAt = performance.now();
      schedule();
      return st;
    },
    pushBar(bar, opts) {
      if (!live()) return;
      model.pushBar(bar, opts?.timeframe ?? model.tf);
      schedule();
    },
    setTimeframe(tf) {
      if (!live()) return;
      model.setTimeframe(tf);
      schedule();
    },
    getTimeframe: () => model.tf,
    setSymbol(symbol) {
      if (!live()) return;
      model.setSymbol(symbol);
      root.setAttribute('aria-label', `${symbol} price chart`);
      schedule();
    },
    setOptions(opts) {
      if (!live()) return;
      model.setOptions(opts);
      main.setFonts(fonts());
      overlay.setFonts(fonts());
      schedule();
    },
    setFeedStatus(status) {
      if (!live()) return;
      model.setFeedStatus(status);
      schedule();
    },
    noteReconnect() {
      if (live()) model.noteReconnect();
    },
    historyFailed(before, opts) {
      if (!live()) return;
      model.historyFailed(before, Date.now(), opts?.timeframe ?? model.tf);
      schedule();
    },
    addIndicator(type, period, color) {
      if (!live()) return '';
      const id = model.addIndicator(type, period, color);
      schedule();
      return id;
    },
    removeIndicator(id) {
      if (!live()) return;
      model.removeIndicator(id);
      schedule();
    },
    clearSelection() {
      if (!live()) return;
      model.clearSelection();
      schedule();
    },
    setMeasureMode(on) {
      if (!live()) return;
      model.setMeasureMode(!!on);
      schedule();
    },
    resize(width, height) {
      if (!live()) return;
      explicitSize = width !== undefined && height !== undefined ? { w: Math.max(0, width), h: Math.max(0, height) } : null;
      if (explicitSize) {
        root.style.width = `${explicitSize.w}px`;
        root.style.height = `${explicitSize.h}px`;
      } else {
        root.style.width = '100%';
        root.style.height = '100%';
      }
      applySize(true);
    },
    fitContent() {
      if (!live()) return;
      model.fitContent();
      schedule();
    },
    resetView() {
      if (!live()) return;
      model.resetView();
      schedule();
    },
    scrollToRealtime() {
      if (!live()) return;
      model.scrollToRealtime();
      schedule();
    },
    getVisibleRange() {
      const s = model.series;
      if (!live() || !view || view.from > view.to) return null;
      return { from: s.t[view.from], to: s.t[view.to] };
    },
    getRangeStats(from, to) {
      // Bars whose open time is in [from, to], the same inclusive rule as getBars(). No overlap -> null.
      if (!live() || !(from <= to)) return null;
      const s = model.series;
      const a = s.lowerBound(from);
      const b = s.lowerBound(to + 1) - 1;
      if (a >= s.length || b < a) return null;
      return rangeStats(s, a, b);
    },
    getIntegrity: () => model.integrity(),
    getStats: () => ({ ...stats }),
    getBars(from = -Infinity, to = Infinity, opts) {
      const s = opts?.timeframe ? model.inst.series.get(opts.timeframe) : model.series;
      const out: Bar[] = [];
      if (!s) return out;
      for (let i = s.lowerBound(from); i < s.length && s.t[i] <= to; i++) out.push(s.bar(i));
      return out;
    },
    describe() {
      return live() ? model.describe(Date.now()) : null;
    },
    on(event, fn) {
      if (!live()) return () => {};
      return model.events.on(event, fn);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      d.dispose();
      model.dispose();
      view = null;
      hits = [];
    },
    get destroyed() {
      return destroyed;
    },
  };
  return api;
}
