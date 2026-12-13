import type { BarSeries } from './bar-series.ts';

/**
 * Vertical coordinate system (linear):
 *   y(p) = top + (max - p) / (max - min) * height
 *   p(y) = max - (y - top) / height * (max - min)
 */
export interface PriceRange {
  min: number;
  max: number;
}

export function priceToY(p: number, r: PriceRange, top: number, height: number): number {
  return top + ((r.max - p) / (r.max - r.min)) * height;
}

export function yToPrice(y: number, r: PriceRange, top: number, height: number): number {
  return r.max - ((y - top) / height) * (r.max - r.min);
}

/** Min low / max high over visible bars (closes only in line mode) plus overlay values. */
export function autoRange(s: BarSeries, from: number, to: number, closesOnly: boolean, extras: readonly Float64Array[]): PriceRange | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i <= to; i++) {
    const l = closesOnly ? s.c[i] : s.l[i];
    const h = closesOnly ? s.c[i] : s.h[i];
    if (l < lo) lo = l;
    if (h > hi) hi = h;
  }
  for (const e of extras) {
    for (let i = from; i <= to && i < e.length; i++) {
      const v = e[i];
      if (v === v) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (hi - lo <= Math.abs(hi) * 1e-9) {
    const pad = Math.abs(hi) * 0.001 || 1;
    lo -= pad;
    hi += pad;
  }
  return { min: lo, max: hi };
}

/** Expand a data range so it leaves `topPx` / `bottomPx` of empty space inside a plot of `height`. */
export function withMargins(r: PriceRange, height: number, topPx: number, bottomPx: number): PriceRange {
  const inner = Math.max(1, height - topPx - bottomPx);
  const per = (r.max - r.min) / inner;
  return { min: r.min - bottomPx * per, max: r.max + topPx * per };
}

/** 1-2-2.5-5 x 10^k step so that about `maxTicks` labels fit. */
export function niceStep(span: number, maxTicks: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, maxTicks);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}

export function priceTicks(r: PriceRange, height: number, minGapPx = 40): { ticks: number[]; step: number } {
  const maxTicks = Math.max(2, Math.floor(height / minGapPx));
  const step = niceStep(r.max - r.min, maxTicks);
  const first = Math.ceil(r.min / step);
  const last = Math.floor(r.max / step);
  const ticks: number[] = [];
  for (let k = first; k <= last && ticks.length < 200; k++) ticks.push(k * step);
  return { ticks, step };
}

/** Exact decimals of a tick step (0.25 -> 2, 0.0002 -> 4), so adjacent axis labels never print the same text. */
export function stepDecimals(step: number): number {
  if (!(step > 0)) return 0;
  for (let d = 0; d < 12; d++) {
    const x = step * 10 ** d;
    if (Math.abs(x - Math.round(x)) < 1e-6 * Math.max(1, x)) return d;
  }
  return 12;
}

export function decimalsForStep(step: number): number {
  if (!(step > 0) || step >= 1) return 0;
  return Math.min(10, Math.ceil(-Math.log10(step) - 1e-9));
}

/** Decimal places actually present in recent prices (2..8). */
export function inferPrecision(s: BarSeries): number {
  // Smallest decimal count (2..8) that represents the recent prices, ignoring float noise such as 338.45001
  // (seen in provider data), which is within one part in 10^7 of 338.45.
  const n = s.length;
  const vals: number[] = [];
  for (let i = Math.max(0, n - 64); i < n; i++) vals.push(s.o[i], s.h[i], s.l[i], s.c[i]);
  if (!vals.length) return 2;
  for (let d = 2; d < 8; d++) {
    const f = 10 ** d;
    let ok = true;
    for (const v of vals) {
      if (Math.abs(v - Math.round(v * f) / f) > Math.max(Math.abs(v) * 1e-7, 1e-12)) {
        ok = false;
        break;
      }
    }
    if (ok) return d;
  }
  return 8;
}
