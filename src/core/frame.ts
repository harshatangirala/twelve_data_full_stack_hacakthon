import type { Cmd, HitRegion, Measure } from './display-list.ts';
import type { Rect, Time } from './types.ts';
import type { IndicatorSpec } from './indicators.ts';
import { TIME_AXIS_H, type ChartModel } from './model.ts';
import { SRC_BACKFILL } from './bar-series.ts';
import { visibleRange } from './time-scale.ts';
import { autoRange, inferPrecision, priceTicks, stepDecimals, withMargins, yToPrice, type PriceRange } from './price-scale.ts';
import { timeLabels, type TimeLabel } from './time-axis.ts';
import { bucketStart, isMissingInterval } from './timeframe.ts';
import { formatClock, formatDuration, formatFullTime, formatHM, formatPct, formatPrice, formatSigned, formatVolume } from './format.ts';

export interface GapMark {
  x: number;
  index: number;
  missing: number;
  from: Time;
  to: Time;
}

/** Everything derived for one frame: layout, visible window, scales. Pure function of the model. */
export interface View {
  width: number;
  height: number;
  plot: Rect;
  priceAxis: Rect;
  timeAxis: Rect;
  from: number;
  to: number;
  spacing: number;
  rightIndex: number;
  range: PriceRange;
  precision: number;
  /** Decimals for axis labels: at least the price precision, more when the tick step needs them. */
  axisPrecision: number;
  ticks: number[];
  labels: TimeLabel[];
  volMax: number;
  hasVolume: boolean;
  inds: Array<{ spec: IndicatorSpec; data: Float64Array }>;
  gaps: GapMark[];
  dpr: number;
}

export function xOf(v: View, i: number): number {
  return v.plot.x + v.plot.w - (v.rightIndex - i) * v.spacing;
}

export function yOf(v: View, p: number): number {
  return v.plot.y + ((v.range.max - p) / (v.range.max - v.range.min)) * v.plot.h;
}

function seriesHasVolume(m: ChartModel): boolean {
  const s = m.series;
  for (let i = Math.max(0, s.length - 300); i < s.length; i++) if (s.v[i] > 0) return true;
  return false;
}

export function computeView(m: ChartModel, measure: Measure): View {
  const s = m.series;
  const n = s.length;
  const W = m.width;
  const H = m.height;
  const plotH = m.plotH;
  const precision = m.opts.pricePrecision === 'auto' ? inferPrecision(s) : m.opts.pricePrecision;
  const inds = m.indicatorData();
  const hasVolume = m.opts.volume && seriesHasVolume(m);

  const pass = (axisW: number) => {
    const plot: Rect = { x: 0, y: 0, w: Math.max(1, W - axisW), h: plotH };
    const vis = visibleRange(m.ts, plot.w, n);
    const from = vis ? vis[0] : 0;
    const to = vis ? vis[1] : -1;
    let range: PriceRange;
    if (!m.priceAuto && m.manualRange) {
      range = m.manualRange;
    } else {
      const raw = vis ? autoRange(s, from, to, m.opts.chartType === 'line', inds.map((d) => d.data)) : null;
      range = raw ? withMargins(raw, plotH, Math.max(56, plotH * 0.1), hasVolume ? plotH * 0.2 : Math.max(18, plotH * 0.08)) : { min: 0, max: 1 };
    }
    return { plot, from, to, range };
  };

  let p = pass(m.axisW);
  const widest = (r: PriceRange): number => {
    const sample = [r.min, r.max, n ? s.c[n - 1] : 0];
    let w = 0;
    for (const v of sample) w = Math.max(w, measure(formatPrice(v, precision), 11, 500, true));
    return Math.ceil(w + 22);
  };
  const need = widest(p.range);
  if (need > m.axisW) {
    m.axisW = need;
    p = pass(m.axisW);
  }
  m.lastRange = p.range;
  const { ticks, step } = priceTicks(p.range, plotH);
  // Auto precision grows until adjacent labels differ (flat or tight FX ranges); a fixed precision is respected and
  // repeated labels are thinned when drawn.
  const axisPrecision = m.opts.pricePrecision === 'auto' ? Math.max(precision, Math.min(10, stepDecimals(step))) : precision;
  const labels = p.from <= p.to ? timeLabels(s, p.from, p.to, m.ts.spacing, m.opts.timeZone) : [];

  let volMax = 0;
  if (hasVolume) for (let i = p.from; i <= p.to; i++) if (s.v[i] > volMax) volMax = s.v[i];

  const v: View = {
    width: W,
    height: H,
    plot: p.plot,
    priceAxis: { x: p.plot.w, y: 0, w: W - p.plot.w, h: plotH },
    timeAxis: { x: 0, y: plotH, w: W, h: TIME_AXIS_H },
    from: p.from,
    to: p.to,
    spacing: m.ts.spacing,
    rightIndex: m.ts.rightIndex,
    range: p.range,
    precision,
    axisPrecision,
    ticks,
    labels,
    volMax,
    hasVolume,
    inds,
    gaps: [],
    dpr: m.dpr,
  };
  if (m.opts.gapMarkers) {
    for (let i = Math.max(1, p.from); i <= p.to; i++) {
      const diff = s.t[i] - s.t[i - 1];
      if (isMissingInterval(diff, s.tf, m.opts.continuous)) {
        v.gaps.push({ x: (xOf(v, i - 1) + xOf(v, i)) / 2, index: i, missing: Math.round(diff / s.tf) - 1, from: s.t[i - 1] + s.tf, to: s.t[i] - s.tf });
      }
    }
  }
  return v;
}

// ------------------------------------------------------------------------------------------ main layer

export function buildMain(m: ChartModel, v: View): Cmd[] {
  const th = m.theme;
  const s = m.series;
  const { plot, priceAxis, timeAxis } = v;
  const out: Cmd[] = [{ k: 'fill', color: th.background }];

  const grid: number[] = [];
  for (const p of v.ticks) {
    const y = yOf(v, p);
    grid.push(plot.x, y, plot.x + plot.w, y);
  }
  for (const lb of v.labels) {
    const x = xOf(v, lb.index);
    grid.push(x, plot.y, x, plot.y + plot.h);
  }
  out.push({ k: 'segs', data: grid, color: th.grid, width: 1 });

  if (m.opts.watermark && plot.w > 200) {
    out.push({
      k: 'text', x: plot.x + plot.w / 2, y: plot.y + plot.h / 2, text: `${m.inst.symbol}  ${m.tf}`,
      color: th.watermark, size: Math.min(72, Math.max(24, plot.w / 9)), weight: 700, align: 'center', baseline: 'middle',
    });
  }

  out.push({ k: 'clip', x: plot.x, y: plot.y, w: plot.w, h: plot.h });
  if (v.from <= v.to) {
    // Missing intervals: explicit seams, never invented flat bars.
    if (v.gaps.length) {
      const seams: number[] = [];
      for (const g of v.gaps) seams.push(g.x, plot.y, g.x, plot.y + plot.h);
      out.push({ k: 'segs', data: seams, color: th.gap, width: 1, dash: [3, 4] });
      for (const g of v.gaps) {
        if (v.spacing >= 3) out.push({ k: 'text', x: g.x, y: plot.y + plot.h - 6, text: `${g.missing} missing`, color: th.gap, size: 10, align: 'center', baseline: 'bottom', bg: th.background, padX: 3, padY: 1 });
      }
    }
    if (v.hasVolume && v.volMax > 0) buildVolume(out, m, v);
    if (m.opts.chartType === 'line') buildLine(out, m, v);
    else buildCandles(out, m, v);
    for (const ind of v.inds) buildIndicator(out, v, ind.data, ind.spec.color);

    // Backfilled bars get a thin accent tick on the bottom edge: provenance stays visible.
    const bf: number[] = [];
    for (let i = v.from; i <= v.to; i++) if (s.src[i] === SRC_BACKFILL) bf.push(xOf(v, i) - v.spacing * 0.4, plot.y + plot.h - 2, Math.max(1, v.spacing * 0.8), 2);
    if (bf.length) out.push({ k: 'rects', data: bf, color: th.accent });

    // Settled bars whose live candle was wrong get a small dot above the high; hover explains the difference.
    const fixes = m.inst.corrections.get(m.tf);
    if (fixes && fixes.size) {
      for (let i = v.from; i <= v.to; i++) {
        const live = fixes.get(s.t[i]);
        if (live && (live[0] !== s.o[i] || live[1] !== s.h[i] || live[2] !== s.l[i] || live[3] !== s.c[i])) out.push({ k: 'circle', x: xOf(v, i), y: yOf(v, s.h[i]) - 7, r: Math.min(2.5, Math.max(1.5, v.spacing * 0.25)), color: th.warn });
      }
    }

    const n = s.length;
    const lastY = yOf(v, s.c[n - 1]);
    const lastUp = s.c[n - 1] >= s.o[n - 1];
    if (lastY >= plot.y && lastY <= plot.y + plot.h) {
      out.push({ k: 'segs', data: [plot.x, lastY, plot.x + plot.w, lastY], color: lastUp ? th.up : th.down, width: 1, dash: [2, 3] });
    }
  }
  out.push({ k: 'unclip' });

  // Price axis
  out.push({ k: 'rect', x: priceAxis.x, y: priceAxis.y, w: priceAxis.w, h: priceAxis.h + timeAxis.h, color: th.background });
  const n = s.length;
  const lastY = n ? yOf(v, s.c[n - 1]) : NaN;
  let prevLabel = '';
  for (const p of v.ticks) {
    const y = yOf(v, p);
    if (y < 8 || y > plot.h - 8) continue;
    if (y > lastY - 14 && y < lastY + 30) continue; // room for the last-price tag and the bar-close countdown under it
    const text = formatPrice(p, v.axisPrecision);
    if (text === prevLabel) continue;
    prevLabel = text;
    out.push({ k: 'text', x: priceAxis.x + 9, y, text, color: th.text, size: 11, mono: true, baseline: 'middle' });
  }
  out.push({ k: 'segs', data: [priceAxis.x, 0, priceAxis.x, plot.h, 0, plot.h, v.width, plot.h], color: th.axisLine, width: 1 });

  // Time axis
  out.push({ k: 'rect', x: timeAxis.x, y: timeAxis.y, w: plot.w, h: timeAxis.h, color: th.background });
  out.push({ k: 'segs', data: [priceAxis.x, 0, priceAxis.x, plot.h, 0, plot.h, v.width, plot.h], color: th.axisLine, width: 1 });
  for (const lb of v.labels) {
    const x = xOf(v, lb.index);
    if (x < 20 || x > plot.w - 20) continue;
    out.push({ k: 'text', x, y: timeAxis.y + timeAxis.h / 2, text: lb.text, color: lb.major ? th.textStrong : th.text, size: 11, weight: lb.major ? 600 : 400, align: 'center', baseline: 'middle' });
  }

  // Last price label
  if (n && lastY >= plot.y - 8 && lastY <= plot.y + plot.h + 8) {
    const up = s.c[n - 1] >= s.o[n - 1];
    out.push({
      k: 'text', x: priceAxis.x + 5, y: Math.min(plot.h - 9, Math.max(9, lastY)), text: formatPrice(s.c[n - 1], v.precision),
      color: '#ffffff', size: 11, weight: 600, mono: true, baseline: 'middle', bg: up ? th.up : th.down, padX: 4, padY: 3, radius: 3,
    });
  }
  return out;
}

function buildCandles(out: Cmd[], m: ChartModel, v: View): void {
  const s = m.series;
  const th = m.theme;
  const hollow = m.opts.chartType === 'hollow';
  const upB: number[] = [];
  const dnB: number[] = [];
  const upW: number[] = [];
  const dnW: number[] = [];
  // Hollow mode: outlined bodies are drawn as four edges, batched with the wicks of the same colour.
  const dpr = v.dpr;
  // Colour rule: candles compare close with open; hollow compares close with the previous close.
  const rising = (i: number): boolean => (hollow ? s.c[i] >= (i > 0 ? s.c[i - 1] : s.o[i]) : s.c[i] >= s.o[i]);
  if (v.spacing >= 2.5) {
    // Odd body width in device pixels so the 1px wick sits exactly in the middle.
    let bw = Math.max(1, Math.floor(v.spacing * dpr * 0.72));
    if (bw % 2 === 0) bw -= 1;
    if (bw < 1) bw = 1;
    const half = (bw - 1) / 2;
    for (let i = v.from; i <= v.to; i++) {
      const cx = Math.round(xOf(v, i) * dpr);
      const o = s.o[i];
      const c = s.c[i];
      const up = rising(i);
      const yo = yOf(v, o);
      const yc = yOf(v, c);
      const top = Math.min(yo, yc);
      const h = Math.max(1 / dpr, Math.abs(yc - yo));
      const x = cx / dpr;
      const wicks = up ? upW : dnW;
      if (hollow && c >= o && bw >= 3) {
        // Hollow body: outline only, and the wick stops at the body so the inside stays empty.
        const x0 = (cx - half) / dpr;
        const x1 = (cx + half) / dpr;
        const bot = top + h;
        wicks.push(x, yOf(v, s.h[i]), x, top, x, bot, x, yOf(v, s.l[i]));
        wicks.push(x0, top, x1, top, x0, bot, x1, bot, x0, top, x0, bot, x1, top, x1, bot);
      } else {
        wicks.push(x, yOf(v, s.h[i]), x, yOf(v, s.l[i]));
        (up ? upB : dnB).push((cx - half) / dpr, top, bw / dpr, h);
      }
    }
  } else {
    // Level of detail: more than one bar per device column -> one high-low stroke per column.
    let col = NaN;
    let hi = 0;
    let lo = 0;
    let op = 0;
    let cl = 0;
    let ref = 0;
    const flush = (): void => {
      if (Number.isNaN(col)) return;
      const x = (col + 0.5) / dpr;
      (cl >= (hollow ? ref : op) ? upW : dnW).push(x, yOf(v, hi), x, yOf(v, lo));
    };
    for (let i = v.from; i <= v.to; i++) {
      const cx = Math.floor(xOf(v, i) * dpr);
      if (cx !== col) {
        flush();
        col = cx;
        hi = s.h[i];
        lo = s.l[i];
        op = s.o[i];
        ref = i > 0 ? s.c[i - 1] : s.o[i];
      } else {
        if (s.h[i] > hi) hi = s.h[i];
        if (s.l[i] < lo) lo = s.l[i];
      }
      cl = s.c[i];
    }
    flush();
  }
  if (upW.length) out.push({ k: 'segs', data: upW, color: th.up, width: 1 });
  if (dnW.length) out.push({ k: 'segs', data: dnW, color: th.down, width: 1 });
  if (upB.length) out.push({ k: 'rects', data: upB, color: th.up });
  if (dnB.length) out.push({ k: 'rects', data: dnB, color: th.down });
}

function buildLine(out: Cmd[], m: ChartModel, v: View): void {
  const s = m.series;
  const pts: number[] = [];
  for (let i = v.from; i <= v.to; i++) pts.push(xOf(v, i), yOf(v, s.c[i]));
  if (pts.length < 4) return;
  const base = v.plot.y + v.plot.h;
  out.push({ k: 'poly', data: [pts[0], base, ...pts, pts[pts.length - 2], base], color: 'transparent', width: 0, fill: m.theme.accentFill });
  out.push({ k: 'poly', data: pts, color: m.theme.accent, width: 1.6 });
}

function buildVolume(out: Cmd[], m: ChartModel, v: View): void {
  const s = m.series;
  const base = v.plot.y + v.plot.h;
  const vh = v.plot.h * 0.16;
  const w = Math.max(1 / v.dpr, v.spacing * 0.72);
  const up: number[] = [];
  const dn: number[] = [];
  for (let i = v.from; i <= v.to; i++) {
    if (!(s.v[i] > 0)) continue;
    const h = (s.v[i] / v.volMax) * vh;
    (s.c[i] >= s.o[i] ? up : dn).push(xOf(v, i) - w / 2, base - h, w, h);
  }
  if (up.length) out.push({ k: 'rects', data: up, color: m.theme.upVolume });
  if (dn.length) out.push({ k: 'rects', data: dn, color: m.theme.downVolume });
}

function buildIndicator(out: Cmd[], v: View, data: Float64Array, color: string): void {
  let pts: number[] = [];
  for (let i = v.from; i <= v.to; i++) {
    const val = data[i];
    if (val !== val) {
      if (pts.length >= 4) out.push({ k: 'poly', data: pts, color, width: 1.4 });
      pts = [];
      continue;
    }
    pts.push(xOf(v, i), yOf(v, val));
  }
  if (pts.length >= 4) out.push({ k: 'poly', data: pts, color, width: 1.4 });
}

// ------------------------------------------------------------------------------------------ overlay layer

export interface OverlayResult {
  cmds: Cmd[];
  hits: HitRegion[];
}

interface Span {
  text: string;
  color: string;
  weight?: number;
  mono?: boolean;
}

function spans(out: Cmd[], measure: Measure, x: number, y: number, parts: Span[], size: number): number {
  let cx = x;
  for (const p of parts) {
    out.push({ k: 'text', x: cx, y, text: p.text, color: p.color, size, weight: p.weight, mono: p.mono, baseline: 'middle' });
    cx += measure(p.text, size, p.weight, p.mono);
  }
  return cx;
}

export function buildOverlay(m: ChartModel, v: View, now: number, measure: Measure): OverlayResult {
  const out: Cmd[] = [];
  const hits: HitRegion[] = [];
  const th = m.theme;
  const s = m.series;
  const n = s.length;
  const { plot } = v;

  if (m.measure) buildMeasure(out, hits, m, v, measure);

  const ch = m.crosshair;
  if (ch && n) {
    const i = Math.max(0, Math.min(n - 1, ch.index));
    const x = xOf(v, i);
    const segs: number[] = [x, plot.y, x, plot.y + plot.h];
    const inPlotY = ch.y >= plot.y && ch.y <= plot.y + plot.h;
    if (inPlotY) segs.push(plot.x, ch.y, plot.x + plot.w, ch.y);
    out.push({ k: 'segs', data: segs, color: th.crosshair, width: 1, dash: [4, 4] });
    if (inPlotY) {
      out.push({
        k: 'text', x: v.priceAxis.x + 5, y: ch.y, text: formatPrice(yToPrice(ch.y, v.range, plot.y, plot.h), v.axisPrecision),
        color: th.labelText, size: 11, mono: true, baseline: 'middle', bg: th.labelBg, padX: 4, padY: 3, radius: 3,
      });
    }
    const tl = formatFullTime(s.t[i], s.tf, m.opts.timeZone);
    const tw = measure(tl, 11, 500) + 12;
    const tx = Math.max(tw / 2, Math.min(plot.w - tw / 2, x));
    out.push({ k: 'text', x: tx, y: v.timeAxis.y + v.timeAxis.h / 2, text: tl, color: th.labelText, size: 11, weight: 500, align: 'center', baseline: 'middle', bg: th.labelBg, padX: 6, padY: 4, radius: 3 });
  }

  buildLegend(out, m, v, measure);

  // Bar-close countdown under the last price label.
  if (n) {
    const last = s.t[n - 1];
    if (bucketStart(now, s.tf) === last) {
      const y = yOf(v, s.c[n - 1]);
      if (y >= plot.y && y <= plot.y + plot.h - 20) {
        const up = s.c[n - 1] >= s.o[n - 1];
        out.push({ k: 'text', x: v.priceAxis.x + 5, y: Math.max(9, y) + 19, text: formatClock(last + s.tf - now), color: '#ffffff', size: 10, mono: true, baseline: 'middle', bg: up ? th.up : th.down, padX: 4, padY: 2, radius: 3 });
      }
    }
  }

  buildStatus(out, m, v, now, measure);

  if (n && !m.ts.following) {
    const label = 'Go live  ›';
    const w = measure(label, 12, 600) + 20;
    const r = { x: plot.x + plot.w - w - 12, y: plot.y + plot.h - 40, w, h: 26 };
    out.push({ k: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, color: th.accent, radius: 13 });
    out.push({ k: 'text', x: r.x + r.w / 2, y: r.y + r.h / 2, text: label, color: '#ffffff', size: 12, weight: 600, align: 'center', baseline: 'middle' });
    hits.push({ id: 'go-live', ...r });
  }

  if (n === 0) {
    const msg = m.loading ? 'Loading history…' : 'Waiting for data…';
    out.push({ k: 'text', x: plot.w / 2, y: plot.h / 2, text: msg, color: th.text, size: 14, align: 'center', baseline: 'middle' });
  } else if (m.loadingOlder) {
    out.push({ k: 'text', x: plot.x + 12, y: plot.y + plot.h / 2, text: '‹ loading older bars', color: th.textStrong, size: 11, baseline: 'middle', bg: th.panelBg, padX: 8, padY: 5, radius: 4 });
  }
  // The X-ray card would cover the measure card: inside a measured range the measure card wins.
  const ms = m.measure ? m.measureStats() : null;
  const insideMeasure = !!ms && !!ch && ch.index >= ms.fromIndex - 1 && ch.index <= ms.toIndex + 1;
  const clicked = m.opts.xray === 'click' ? m.pinnedIndex() : -1;
  if (clicked >= 0) {
    // The card stays on the clicked bar, wherever the pointer goes. Panned out of view: it waits.
    const x = xOf(v, clicked);
    if (x >= plot.x && x <= plot.x + plot.w) {
      out.push({ k: 'segs', data: [x, plot.y, x, plot.y + plot.h], color: th.accent, width: 1.5 });
      const r = buildXray(out, m, v, clicked, x, m.pinned!.y, measure);
      if (r) {
        out.push({ k: 'text', x: r.x + r.w - 14, y: r.y + 14, text: '✕', color: th.textStrong, size: 13, align: 'center', baseline: 'middle' });
        hits.push({ id: 'xray-close', x: r.x + r.w - 30, y: r.y, w: 30, h: 30 });
      }
    }
  } else if (ch && n && m.opts.xray !== false && !m.measure?.dragging && !insideMeasure) {
    const gap = v.gaps.find((g) => Math.abs(g.x - ch.x) <= 6);
    if (gap) buildGapTip(out, m, v, gap, ch.x, ch.y);
    else if (m.opts.xray === true) buildXray(out, m, v, Math.max(0, Math.min(n - 1, ch.index)), ch.x, ch.y, measure);
  }

  return { cmds: out, hits };
}

function buildLegend(out: Cmd[], m: ChartModel, v: View, measure: Measure): void {
  const th = m.theme;
  const s = m.series;
  const n = s.length;
  const x = v.plot.x + 12;
  let y = v.plot.y + 16;
  const compact = v.plot.w < 560;
  const head: Span[] = [{ text: m.inst.symbol, color: th.textStrong, weight: 700 }, { text: `  ${m.tf}`, color: th.text, weight: 600 }];
  if (m.opts.sourceLabel && !compact) head.push({ text: `  ·  ${m.opts.sourceLabel}`, color: th.textMuted });
  spans(out, measure, x, y, head, 13);
  if (!n) return;
  const i = m.crosshair ? Math.max(0, Math.min(n - 1, m.crosshair.index)) : n - 1;
  const o = s.o[i];
  const c = s.c[i];
  const ref = i > 0 ? s.c[i - 1] : o;
  const col = c >= o ? th.up : th.down;
  const prec = v.precision;
  y += 19;
  const parts: Span[] = compact
    ? [
        { text: 'H ', color: th.textMuted }, { text: formatPrice(s.h[i], prec), color: col, mono: true },
        { text: '  L ', color: th.textMuted }, { text: formatPrice(s.l[i], prec), color: col, mono: true },
        { text: `  ${formatPct(ref ? (c - ref) / ref : 0)}`, color: col, mono: true },
      ]
    : [
        { text: 'O ', color: th.textMuted }, { text: formatPrice(o, prec), color: col, mono: true },
        { text: '  H ', color: th.textMuted }, { text: formatPrice(s.h[i], prec), color: col, mono: true },
        { text: '  L ', color: th.textMuted }, { text: formatPrice(s.l[i], prec), color: col, mono: true },
        { text: '  C ', color: th.textMuted }, { text: formatPrice(c, prec), color: col, mono: true },
        { text: `  ${formatSigned(c - ref, prec)} (${formatPct(ref ? (c - ref) / ref : 0)})`, color: col, mono: true },
      ];
  if (s.v[i] > 0) parts.push({ text: '  Vol ', color: th.textMuted }, { text: formatVolume(s.v[i]), color: th.text, mono: true });
  spans(out, measure, x, y, parts, 11);
  if (v.inds.length) {
    y += 17;
    const ip: Span[] = [];
    for (const ind of v.inds) {
      const val = ind.data[i];
      ip.push({ text: `${ind.spec.type.toUpperCase()} ${ind.spec.period} `, color: ind.spec.color, weight: 600 }, { text: `${val === val ? formatPrice(val, prec) : '—'}   `, color: ind.spec.color, mono: true });
    }
    spans(out, measure, x, y, ip, 11);
  }
}

function card(out: Cmd[], m: ChartModel, r: Rect): void {
  out.push({ k: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, color: m.theme.panelBg, radius: 6, stroke: m.theme.panelBorder });
}

function placeCard(v: View, ax: number, ay: number, w: number, h: number): Rect {
  const { plot } = v;
  // Never taller than the plot allows: short charts (phones, embeds) pull the card up under the legend.
  const top = plot.y + Math.max(4, Math.min(70, plot.h - h - 4));
  if (plot.w < 420) {
    // Phones: centre it, and on the far side of the finger so it is not covered.
    const y = ay < plot.y + plot.h / 2 ? plot.y + plot.h - h - 6 : top;
    return { x: plot.x + Math.max(4, (plot.w - w) / 2), y: Math.max(plot.y + 4, y), w, h };
  }
  let x = ax + 18;
  if (x + w > plot.x + plot.w - 8) x = ax - 18 - w;
  x = Math.max(plot.x + 8, x);
  const y = Math.max(top, Math.min(plot.y + plot.h - h - 8, ay - h / 2));
  return { x, y, w, h };
}

/**
 * BAR X-RAY: the path inside one candle and what it can prove. The order of the extremes is stated only when the
 * evidence settles it (complete one-minute bars in different minutes, or a complete sample of received prices);
 * otherwise the card says "order unknown" and why.
 */
function buildXray(out: Cmd[], m: ChartModel, v: View, i: number, ax: number, ay: number, measure: Measure): Rect | null {
  const th = m.theme;
  const s = m.series;
  if (v.plot.w < 270 || v.plot.h < 190) return null;
  const path = m.intrabar(i);
  const live = m.inst.corrections.get(m.tf)?.get(s.t[i]);
  const names = ['O', 'H', 'L', 'C'];
  const official = [s.o[i], s.h[i], s.l[i], s.c[i]];
  const diffs: string[] = [];
  if (live) {
    for (let k = 0; k < 4 && diffs.length < 2; k++) {
      if (live[k] !== official[k]) diffs.push(`${names[k]} ${formatPrice(live[k], v.precision)}→${formatPrice(official[k], v.precision)}`);
    }
  }
  const w = 264;
  let h = (path ? 152 : 64) + (diffs.length ? 20 : 0);
  // The evidence strip needs its own room; a very short plot keeps the plain card.
  const cells = path && v.plot.h >= h + 50 ? m.intrabarEvidence(i) : null;
  if (cells) h += 46;
  const r = placeCard(v, ax, ay, w, h);
  card(out, m, r);
  const tz = m.opts.timeZone;
  const title = `BAR X-RAY  ·  ${formatHM(s.t[i], tz)} → ${formatHM(s.t[i] + s.tf, tz)}`;
  out.push({ k: 'text', x: r.x + 10, y: r.y + 14, text: title, color: th.text, size: 10, weight: 700, baseline: 'middle' });
  if (diffs.length) {
    // Settlement: the live candle vs the provider's official aggregate for the same bar.
    out.push({ k: 'text', x: r.x + 10, y: r.y + h - 12, text: `SETTLED  ${diffs.join('  ')}`, color: th.warn, size: 10, weight: 600, mono: true, baseline: 'middle' });
  }
  if (!path) {
    out.push({ k: 'text', x: r.x + 10, y: r.y + 34, text: 'No intrabar data for this bar.', color: th.textStrong, size: 11, baseline: 'middle' });
    out.push({ k: 'text', x: r.x + 10, y: r.y + 50, text: m.tf === '1m' ? 'Prices are recorded live from chart open.' : 'Minute bars may still be loading. Try again shortly.', color: th.textMuted, size: 10, baseline: 'middle' });
    return r;
  }
  const { times, prices, t0, t1 } = path;
  let hi = s.h[i];
  let lo = s.l[i];
  for (let k = 0; k < prices.length; k++) {
    if (prices[k] > hi) hi = prices[k];
    if (prices[k] < lo) lo = prices[k];
  }
  const mins = path.minutes;
  if (mins) {
    for (let k = 0; k < mins.h.length; k++) {
      if (mins.h[k] > hi) hi = mins.h[k];
      if (mins.l[k] < lo) lo = mins.l[k];
    }
  }
  const gx = r.x + 10;
  const gw = w - 20;
  const gy = r.y + 26;
  const gh = 64;
  const px = (t: number): number => gx + ((t - t0) / (t1 - t0)) * gw;
  const py = (p: number): number => (hi === lo ? gy + gh / 2 : gy + ((hi - p) / (hi - lo)) * gh);
  out.push({ k: 'rect', x: gx, y: gy, w: gw, h: gh, color: th.accentFill, radius: 3 });
  const openY = py(s.o[i]);
  out.push({ k: 'segs', data: [gx, openY, gx + gw, openY], color: th.textMuted, width: 1, dash: [2, 3] });
  let hx: number;
  let lx: number;
  if (mins) {
    // One wick per minute (its high-low), the line joins the open and each minute's close.
    const step = gw / Math.max(1, Math.round((t1 - t0) / 60_000));
    const wicks: number[] = [];
    for (let k = 0; k < mins.t.length; k++) {
      const x = px(mins.t[k]) + step / 2;
      wicks.push(x, py(mins.h[k]), x, py(mins.l[k]));
    }
    out.push({ k: 'segs', data: wicks, color: th.textMuted, width: Math.max(1, Math.min(4, step * 0.35)) });
    hx = px(path.highAt) + step / 2;
    lx = px(path.lowAt) + step / 2;
  } else {
    hx = px(path.highAt);
    lx = px(path.lowAt);
  }
  const pts: number[] = [];
  for (let k = 0; k < times.length; k++) pts.push(px(times[k]), py(prices[k]));
  out.push({ k: 'poly', data: pts, color: th.accent, width: 1.5 });
  out.push({ k: 'circle', x: hx, y: py(path.high), r: 3.5, color: th.up });
  out.push({ k: 'circle', x: lx, y: py(path.low), r: 3.5, color: th.down });

  if (cells) {
    // One labelled cell per expected minute, lined up under the graph.
    const cw = gw / cells.length;
    // Say what the boxes are: without this, a row of times reads as unexplained numbers.
    out.push({ k: 'text', x: gx, y: gy + gh + 11, text: `The ${cells.length} minutes in this candle  ·  H high, L low`, color: th.text, size: 10, baseline: 'middle' });
    const top = gy + gh + 18;
    cells.forEach((c, k) => {
      const x = gx + k * cw;
      const mark = c.mark === 'H' ? th.up : c.mark === 'L' ? th.down : null;
      out.push({ k: 'rect', x: x + 1, y: top, w: cw - 2, h: 26, color: c.status === 'official' ? th.accentFill : 'rgba(0,0,0,0)', radius: 3, stroke: mark ?? (c.status === 'provisional' ? th.warn : th.panelBorder) });
      const wide = cw >= 40;
      const head = wide ? `${c.mark ? `${c.mark} ` : ''}${formatHM(c.t, tz)}` : (c.mark ?? (c.status === 'official' ? '✓' : c.status === 'provisional' ? '?' : '–'));
      const color = mark ?? (c.status === 'provisional' ? th.warn : th.textStrong);
      out.push({ k: 'text', x: x + cw / 2, y: top + (wide ? 8 : 13), text: head, color, size: 10, weight: 700, mono: true, align: 'center', baseline: 'middle' });
      if (wide) out.push({ k: 'text', x: x + cw / 2, y: top + 19, text: c.status === 'provisional' ? 'prov.' : c.status, color: c.status === 'provisional' ? th.warn : th.textMuted, size: 9, align: 'center', baseline: 'middle' });
    });
  }

  const y1 = gy + gh + 16 + (cells ? 46 : 0);
  const where = (t: Time): string => (mins ? formatHM(t, tz) : `+${formatClock(t - t0)}`);
  if (path.order === 'unknown') {
    spans(out, measure, r.x + 10, y1, [
      { text: 'Order unknown', color: th.textStrong, weight: 700 },
      { text: `   ${path.reason}`, color: th.textMuted },
    ], 11);
  } else {
    const highFirst = path.order === 'high-first';
    spans(out, measure, r.x + 10, y1, [
      { text: highFirst ? 'High first ▲' : 'Low first ▼', color: highFirst ? th.up : th.down, weight: 700 },
      { text: mins ? `   H in ${where(path.highAt)} · L in ${where(path.lowAt)}` : `   ${path.reason}`, color: th.text, mono: !!mins },
    ], 11);
  }
  const src = mins
    ? `${path.samples} × 1m bars${path.complete ? ' (complete)' : ' (partial)'}`
    : `${path.samples} live prices sampled${path.complete ? '' : ' (partial)'}`;
  out.push({ k: 'text', x: r.x + 10, y: y1 + 17, text: `Range ${formatPct((s.h[i] - s.l[i]) / s.l[i])}  ·  ${src}`, color: th.textMuted, size: 10, baseline: 'middle' });
  const note = mins
    ? path.complete
      ? 'Provider minute bars: order across minutes is exact.'
      : 'Partial evidence: the order is not claimed.'
    : 'Sampled about once a second: a trade between samples is not seen.';
  out.push({ k: 'text', x: r.x + 10, y: y1 + 33, text: note, color: th.textMuted, size: 10, baseline: 'middle' });
  return r;
}

function buildGapTip(out: Cmd[], m: ChartModel, v: View, g: GapMark, ax: number, ay: number): void {
  const th = m.theme;
  const tz = m.opts.timeZone;
  const r = placeCard(v, ax, ay, 252, 66);
  card(out, m, r);
  out.push({ k: 'text', x: r.x + 10, y: r.y + 15, text: `FEED GAP  ·  ${g.missing} × ${m.tf} bar${g.missing === 1 ? '' : 's'} missing`, color: th.gap, size: 11, weight: 700, baseline: 'middle' });
  out.push({ k: 'text', x: r.x + 10, y: r.y + 33, text: `${formatHM(g.from, tz)} → ${formatHM(g.to + m.series.tf, tz)}  (${formatDuration(g.to + m.series.tf - g.from)})`, color: th.textStrong, size: 11, mono: true, baseline: 'middle' });
  out.push({ k: 'text', x: r.x + 10, y: r.y + 50, text: 'Not filled with fake bars. Healed on backfill.', color: th.textMuted, size: 10, baseline: 'middle' });
}

/** INSTANT MEASURE: drag across bars for return, drawdown, volatility and trend efficiency. */
function buildMeasure(out: Cmd[], hits: HitRegion[], m: ChartModel, v: View, measure: Measure): void {
  const st = m.measureStats();
  if (!st) return;
  const th = m.theme;
  const { plot } = v;
  const x0 = Math.max(plot.x, xOf(v, st.fromIndex) - v.spacing / 2);
  const x1 = Math.min(plot.x + plot.w, xOf(v, st.toIndex) + v.spacing / 2);
  if (x1 <= x0) return;
  const up = st.change >= 0;
  const col = up ? th.up : th.down;
  out.push({ k: 'rect', x: x0, y: plot.y, w: x1 - x0, h: plot.h, color: up ? 'rgba(34,197,94,0.07)' : 'rgba(244,63,94,0.07)' });
  out.push({ k: 'segs', data: [x0, plot.y, x0, plot.y + plot.h, x1, plot.y, x1, plot.y + plot.h], color: col, width: 1, dash: [3, 3] });
  const ax = xOf(v, st.fromIndex);
  const bx = xOf(v, st.toIndex);
  const ay = yOf(v, st.open);
  const by = yOf(v, st.close);
  out.push({ k: 'poly', data: [ax, ay, bx, by], color: col, width: 1.5 });
  // Each end is named with the price it is snapped to, so the measurement can be read and checked.
  const end = (x: number, y: number, i: number, p: number, side: -1 | 1): void => {
    out.push({ k: 'circle', x, y, r: 4.5, color: col });
    const b = m.series.bar(i);
    const name = p === b.high ? 'H' : p === b.low ? 'L' : p === b.close ? 'C' : p === b.open ? 'O' : '';
    const text = `${name} ${formatPrice(p, v.precision)}`.trim();
    const half = measure(text, 10, 700, true) / 2 + 4;
    const tx = Math.max(plot.x + half, Math.min(plot.x + plot.w - half, x + side * (half + 4)));
    out.push({ k: 'text', x: tx, y: Math.max(plot.y + 10, Math.min(plot.y + plot.h - 10, y + (name === 'L' ? 14 : -14))), text, color: th.labelText, size: 10, weight: 700, mono: true, align: 'center', baseline: 'middle', bg: th.labelBg, padX: 4, padY: 3, radius: 3 });
  };
  end(ax, ay, st.fromIndex, st.open, -1);
  end(bx, by, st.toIndex, st.close, 1);

  if (!m.opts.measureCard) return;

  const w = 260;
  const lines = Number.isFinite(st.realizedVolPct) ? 6 : 5;
  const h = 34 + lines * 16;
  const cx = Math.max(plot.x + 8, Math.min(plot.x + plot.w - w - 8, (x0 + x1) / 2 - w / 2));
  const r = { x: cx, y: plot.y + 62, w, h };
  // Never hide an end under the card: it has to stay visible to be adjusted.
  const under = (x: number, y: number): boolean => x > r.x - 8 && x < r.x + r.w + 8 && y > r.y - 20 && y < r.y + r.h + 20;
  if (under(ax, ay) || under(bx, by)) r.y = Math.max(r.y, plot.y + plot.h - h - 8);
  card(out, m, r);
  const prec = v.precision;
  const tz = m.opts.timeZone;
  let y = r.y + 17;
  spans(out, measure, r.x + 10, y, [
    { text: `${up ? '▲' : '▼'} ${formatPct(st.changePct)}`, color: col, weight: 700, mono: true },
    { text: `   ${formatSigned(st.change, prec)}`, color: col, mono: true },
  ], 13);
  out.push({ k: 'text', x: r.x + w - 12, y, text: '×', color: th.text, size: 15, align: 'right', baseline: 'middle' });
  hits.push({ id: 'measure-close', x: r.x + w - 28, y: r.y + 2, w: 26, h: 26 });
  y += 20;
  const row = (label: string, value: string, color = th.textStrong): void => {
    out.push({ k: 'text', x: r.x + 10, y, text: label, color: th.textMuted, size: 11, baseline: 'middle' });
    out.push({ k: 'text', x: r.x + w - 12, y, text: value, color, size: 11, mono: true, align: 'right', baseline: 'middle' });
    y += 16;
  };
  row('Span', `${st.bars} bars · ${formatDuration(st.durationMs)} · ${formatHM(st.from, tz)}→${formatHM(st.to, tz)}`);
  row('High / Low', `${formatPrice(st.high, prec)} / ${formatPrice(st.low, prec)}`);
  row('Drawdown · run-up (at least)', `${formatPct(st.maxDrawdownPct)} · ${formatPct(st.maxRunUpPct)}`, th.textStrong);
  row('Trend efficiency', `${st.efficiency.toFixed(2)}  ${st.efficiency >= 0.6 ? 'trend' : st.efficiency <= 0.25 ? 'chop' : 'mixed'}`);
  if (Number.isFinite(st.realizedVolPct)) row('Realized vol (ann., 24/7)', formatPct(st.realizedVolPct, 1).replace('+', ''));
  row('Up / down bars', `${st.upBars} / ${st.downBars}${st.volume > 0 ? ` · vol ${formatVolume(st.volume)}` : ''}`);
}

function buildStatus(out: Cmd[], m: ChartModel, v: View, now: number, measure: Measure): void {
  const th = m.theme;
  const st = m.inst.stats;
  const f = m.feed;
  if (f.state === 'idle') return;
  const age = st.lastTickAt ? (now - st.lastTickAt) / 1000 : NaN;
  let label: string;
  let color: string;
  switch (f.state) {
    case 'live':
      if (!st.ticks) {
        label = 'LIVE · no ticks yet';
        color = th.textMuted;
      } else if (Number.isFinite(age) && age > 15) {
        label = `LIVE · quiet ${age.toFixed(0)}s`;
        color = th.warn;
      } else {
        label = Number.isFinite(age) ? `LIVE · ${age.toFixed(1)}s` : 'LIVE';
        color = th.ok;
      }
      break;
    case 'connecting':
      label = 'CONNECTING…';
      color = th.warn;
      break;
    case 'reconnecting': {
      const wait = f.retryAt ? Math.max(0, Math.ceil((f.retryAt - now) / 1000)) : 0;
      label = `RECONNECTING #${f.attempt ?? 1}${wait ? ` · ${wait}s` : ''}`;
      color = th.danger;
      break;
    }
    case 'stale':
      label = `STALE · ${Number.isFinite(age) ? age.toFixed(0) : '?'}s`;
      color = th.warn;
      break;
    default:
      label = 'OFFLINE';
      color = th.textMuted;
  }
  if (f.message) label += ` · ${f.message}`;
  // Narrow plots (phones, small embeds): the legend needs the top row, so the badge moves to the bottom-left.
  const narrow = v.plot.w < 560;
  const tw = measure(label, 11, 700);
  const x = narrow ? v.plot.x + 12 + tw + 26 : v.plot.x + v.plot.w - 12;
  const y = narrow ? v.plot.y + v.plot.h - 18 : v.plot.y + 16;
  out.push({ k: 'rect', x: x - tw - 26, y: y - 11, w: tw + 26, h: 22, color: th.panelBg, radius: 11, stroke: th.panelBorder });
  out.push({ k: 'circle', x: x - tw - 13, y, r: 3.5, color });
  out.push({ k: 'text', x, y, text: label, color, size: 11, weight: 700, align: 'right', baseline: 'middle' });
  const parts: string[] = [];
  if (st.duplicates) parts.push(`dup ${st.duplicates}`);
  if (st.outOfOrder) parts.push(`out-of-order ${st.outOfOrder}`);
  if (st.gapsDetected) parts.push(`gaps ${st.gapsDetected}`);
  if (st.backfilledBars) parts.push(`healed ${st.backfilledBars}`);
  if (st.correctedBars) parts.push(`corrected ${st.correctedBars}`);
  if (st.reconnects) parts.push(`reconnects ${st.reconnects}`);
  if (parts.length) {
    if (narrow) out.push({ k: 'text', x: v.plot.x + 12, y: y - 22, text: parts.join('  ·  '), color: th.textMuted, size: 10, align: 'left', baseline: 'middle' });
    else out.push({ k: 'text', x, y: y + 22, text: parts.join('  ·  '), color: th.textMuted, size: 10, align: 'right', baseline: 'middle' });
  }
}
