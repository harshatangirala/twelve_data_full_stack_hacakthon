/**
 * Horizontal coordinate system. Bars are placed by LOGICAL INDEX, not by time:
 *   x(i) = plotW - (rightIndex - i) * spacing        (centre of bar i, CSS px)
 *   i(x) = rightIndex - (plotW - x) / spacing
 * `rightIndex` is the (fractional) logical index sitting exactly on the right edge of the plot.
 * Index spacing means weekends and feed gaps do not leave empty holes; gaps are drawn as explicit
 * markers instead, so they are visible without distorting candle widths.
 */
export interface TimeScaleState {
  spacing: number;
  rightIndex: number;
  following: boolean;
}

export const MIN_SPACING = 0.5;
export const MAX_SPACING = 64;

export function indexToX(ts: TimeScaleState, plotW: number, i: number): number {
  return plotW - (ts.rightIndex - i) * ts.spacing;
}

export function xToIndex(ts: TimeScaleState, plotW: number, x: number): number {
  return ts.rightIndex - (plotW - x) / ts.spacing;
}

/** Inclusive index range that intersects the plot (one bar of slack each side), or null. */
export function visibleRange(ts: TimeScaleState, plotW: number, n: number): [number, number] | null {
  if (n <= 0) return null;
  const from = Math.max(0, Math.floor(xToIndex(ts, plotW, 0)) - 1);
  const to = Math.min(n - 1, Math.ceil(ts.rightIndex) + 1);
  return from <= to ? [from, to] : null;
}

/** Keep at least a few bars on screen and at most half a screen of empty future. Updates `following`. */
export function clampView(ts: TimeScaleState, plotW: number, n: number): void {
  const visible = plotW / ts.spacing;
  const max = Math.max(0, n - 1) + Math.max(2, visible * 0.5);
  const min = Math.min(Math.max(0, n - 1), 3);
  if (ts.rightIndex > max) ts.rightIndex = max;
  if (ts.rightIndex < min) ts.rightIndex = min;
  ts.following = n === 0 || ts.rightIndex >= n - 1;
}

/** Zoom keeping the bar under `anchorX` fixed on screen. `factor` > 1 widens bars. */
export function zoomAt(ts: TimeScaleState, plotW: number, anchorX: number, factor: number, n: number): void {
  const anchor = xToIndex(ts, plotW, anchorX);
  const spacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, ts.spacing * factor));
  if (spacing === ts.spacing) return;
  ts.spacing = spacing;
  ts.rightIndex = anchor + (plotW - anchorX) / spacing;
  clampView(ts, plotW, n);
}

/** Drag by dx CSS px. Positive dx moves content right (reveals older bars). */
export function panBy(ts: TimeScaleState, plotW: number, dx: number, n: number): void {
  ts.rightIndex -= dx / ts.spacing;
  clampView(ts, plotW, n);
}

export function toRealtime(ts: TimeScaleState, n: number, rightOffset: number): void {
  ts.rightIndex = Math.max(0, n - 1) + rightOffset;
  ts.following = true;
}

export function fitAll(ts: TimeScaleState, plotW: number, n: number, rightOffset: number): void {
  ts.spacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, plotW / Math.max(1, n + rightOffset)));
  toRealtime(ts, n, rightOffset);
}
