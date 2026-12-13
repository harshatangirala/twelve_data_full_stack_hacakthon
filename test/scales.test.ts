// Time scale (logical index), price scale and range statistics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BarSeries, clampView, indexToX, niceStep, priceTicks, rangeStats, xToIndex, zoomAt, panBy, inferPrecision,
  type TimeScaleState, type Bar,
} from '../src/core/index.ts';

const W = 1000;

test('zoom keeps the bar under the cursor fixed', () => {
  const ts: TimeScaleState = { spacing: 10, rightIndex: 500, following: false };
  const anchorX = 320;
  const before = xToIndex(ts, W, anchorX);
  zoomAt(ts, W, anchorX, 1.7, 1000);
  assert.ok(Math.abs(xToIndex(ts, W, anchorX) - before) < 1e-9);
  assert.ok(Math.abs(indexToX(ts, W, before) - anchorX) < 1e-9);
});

test('zoom is clamped to sane spacing', () => {
  const ts: TimeScaleState = { spacing: 10, rightIndex: 500, following: false };
  for (let i = 0; i < 50; i++) zoomAt(ts, W, 500, 2, 1000);
  assert.equal(ts.spacing, 64);
  for (let i = 0; i < 80; i++) zoomAt(ts, W, 500, 0.5, 1000);
  assert.equal(ts.spacing, 0.5);
});

test('pan cannot lose the data and following tracks the right edge', () => {
  const ts: TimeScaleState = { spacing: 10, rightIndex: 99, following: true };
  panBy(ts, W, 1e6, 100); // drag far right: older data
  assert.equal(ts.rightIndex, 3, 'at least a few bars stay on screen');
  assert.equal(ts.following, false);
  panBy(ts, W, -1e6, 100); // drag far left: into the future
  assert.ok(ts.rightIndex <= 99 + 50 && ts.following);
});

test('clampView with no data is a no-op that stays live', () => {
  const ts: TimeScaleState = { spacing: 10, rightIndex: 4, following: false };
  clampView(ts, W, 0);
  assert.equal(ts.following, true);
});

test('nice steps are 1/2/2.5/5 × 10^k', () => {
  for (const span of [0.0007, 0.03, 1, 7, 123, 4567, 98765, 1.2e7]) {
    const s = niceStep(span, 8);
    const m = s / 10 ** Math.floor(Math.log10(s) + 1e-9);
    assert.ok([1, 2, 2.5, 5].some((x) => Math.abs(m - x) < 1e-9), `${span} -> ${s}`);
    assert.ok(span / s <= 8 + 1e-9);
  }
});

test('price ticks are inside the range and evenly spaced', () => {
  const { ticks, step } = priceTicks({ min: 48_123.4, max: 48_711.9 }, 600);
  assert.ok(ticks.length >= 4);
  for (const t of ticks) assert.ok(t >= 48_123.4 && t <= 48_711.9);
  for (let i = 1; i < ticks.length; i++) assert.ok(Math.abs(ticks[i] - ticks[i - 1] - step) < 1e-6);
});

function series(closes: number[]): BarSeries {
  const s = new BarSeries(60_000);
  const b: Bar[] = closes.map((c, i) => ({ time: i * 60_000, open: i ? closes[i - 1] : c, high: Math.max(c, i ? closes[i - 1] : c), low: Math.min(c, i ? closes[i - 1] : c), close: c }));
  s.load(b, false);
  return s;
}

test('range stats: change, drawdown, run-up, efficiency', () => {
  const s = series([100, 110, 99, 120, 115]);
  const r = rangeStats(s, 0, 4)!;
  assert.equal(r.bars, 5);
  assert.equal(r.change, 15);
  assert.ok(Math.abs(r.changePct - 0.15) < 1e-12, 'ratios, formatted as % at the edge');
  assert.ok(Math.abs(r.maxDrawdownPct - (99 - 110) / 110) < 1e-12);
  assert.ok(r.maxRunUpPct > 0);
  assert.ok(Math.abs(r.efficiency - 15 / (10 + 11 + 21 + 5)) < 1e-9);
  assert.equal(r.upBars + r.downBars, 4);
  assert.ok(Number.isFinite(r.realizedVolPct) && r.realizedVolPct > 0);
});

test('range stats accept reversed and clamped indices', () => {
  const s = series([1, 2, 3, 4]);
  assert.deepEqual(rangeStats(s, 3, 0)!.change, rangeStats(s, 0, 3)!.change);
  assert.equal(rangeStats(s, -5, 99)!.bars, 4);
});

test('price precision is inferred from the data', () => {
  assert.equal(inferPrecision(series([1.08123, 1.08127, 1.0813])), 5);
  assert.equal(inferPrecision(series([48_200.5, 48_201.25])), 2);
});

test('price precision ignores provider float noise', () => {
  assert.equal(inferPrecision(series([339.48001, 340.35001, 338.20001, 338.45001])), 2);
  assert.equal(inferPrecision(series([0.00012345, 0.00012351])), 8);
});
