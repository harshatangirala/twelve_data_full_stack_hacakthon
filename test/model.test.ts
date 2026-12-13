// Chart model without a DOM: viewport behaviour under live data, paging and timeframe switches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChartModel, computeView, buildMain, buildOverlay, type Bar, type ChartEvents } from '../src/core/index.ts';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 13, 8, 0);
const bars = (n: number, start = T0, step = M): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ time: start + i * step, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i }));
const measure = (text: string, size: number) => text.length * size * 0.6;

function model(): ChartModel {
  const m = new ChartModel({ symbol: 'X', timeframe: '1m' });
  m.setSize(900, 500, 1);
  return m;
}

test('asks for history once when empty, then pages older data near the left edge', () => {
  const m = model();
  const req: Array<ChartEvents['requestHistory']> = [];
  m.events.on('requestHistory', (r) => req.push(r));
  m.maybeRequestHistory();
  m.maybeRequestHistory();
  assert.equal(req.length, 1);
  assert.equal(req[0].before, null);
  m.setHistory(bars(100, T0 + 1000 * M));
  m.fitContent();
  m.maybeRequestHistory();
  assert.equal(req.length, 2);
  assert.equal(req[1].before, T0 + 1000 * M);
  const added = m.prependHistory(bars(50, T0 + 950 * M));
  assert.equal(added, 50);
  assert.equal(m.series.length, 150);
});

test('following view advances with appended bars; a panned view stays put', () => {
  const m = model();
  m.setHistory(bars(200));
  const r0 = m.ts.rightIndex;
  m.applyTick({ time: T0 + 200 * M + 5, price: 300 }, T0 + 200 * M + 5);
  assert.equal(m.ts.rightIndex, r0 + 1, 'following');
  m.pan(400);
  const r1 = m.ts.rightIndex;
  m.applyTick({ time: T0 + 201 * M + 5, price: 301 }, T0 + 201 * M + 5);
  assert.equal(m.ts.rightIndex, r1, 'user is looking at the past: no jump');
});

test('a late insert before the view shifts indices so the same bars stay on screen', () => {
  const m = model();
  m.setHistory(bars(50));
  m.applyTick({ time: T0 + 55 * M + 1, price: 10 }, 0); // gap of 5
  m.pan(100);
  const t = m.series.t[Math.round(m.ts.rightIndex)];
  m.applyTick({ time: T0 + 52 * M + 1, price: 10 }, 0); // insert inside the gap
  assert.equal(m.series.t[Math.round(m.ts.rightIndex)], t);
});

test('gap event carries the missing interval', () => {
  const m = model();
  const gaps: Array<ChartEvents['gap']> = [];
  m.events.on('gap', (g) => gaps.push(g));
  m.setHistory(bars(10));
  m.applyTick({ time: T0 + 13 * M + 1, price: 1 }, 0);
  assert.deepEqual(gaps.map((g) => [g.from, g.to, g.missing]), [[T0 + 10 * M, T0 + 13 * M, 3]]);
});

test('timeframe switch keeps the same moment in the centre', () => {
  const m = model();
  m.setHistory(bars(3000));
  m.setHistory(bars(600, T0, 5 * M), '5m');
  m.pan(3000);
  const mid = (mm: ChartModel) => mm.series.t[Math.round(mm.ts.rightIndex - mm.plotW / mm.ts.spacing / 2)];
  const before = mid(m);
  m.setTimeframe('5m');
  assert.ok(Math.abs(mid(m) - before) <= 10 * M, `${new Date(mid(m)).toISOString()} vs ${new Date(before).toISOString()}`);
});

test('frames build from plain data: no DOM needed', () => {
  const m = model();
  m.setHistory(bars(500));
  m.addIndicator('ema', 20);
  const v = computeView(m, measure);
  const cmds = buildMain(m, v);
  assert.ok(cmds.some((c) => c.k === 'rects'), 'candles are batched into a few commands');
  assert.ok(cmds.length < 200, `commands stay batched: ${cmds.length}`);
  const ov = buildOverlay(m, v, T0 + 500 * M, measure);
  assert.ok(Array.isArray(ov.cmds));
  assert.ok(v.to - v.from + 1 <= Math.ceil(m.plotW / m.ts.spacing) + 2, 'only the visible window is drawn');
});

test('memory cap trims the oldest bars and keeps the view', () => {
  const m = new ChartModel({ symbol: 'X', timeframe: '1m', maxBars: 1000 });
  m.setSize(900, 500, 1);
  m.setHistory(bars(1000));
  for (let i = 0; i < 300; i++) m.applyTick({ time: T0 + (1000 + i) * M + 1, price: 50 }, 0);
  assert.ok(m.series.length <= 1000);
  assert.equal(m.series.lastTime, T0 + 1299 * M);
});

test('history failures back off instead of retrying every frame', () => {
  const m = model();
  const req: Array<ChartEvents['requestHistory']> = [];
  m.events.on('requestHistory', (r) => req.push(r));
  const t = 1_000_000;
  m.maybeRequestHistory(t);
  m.historyFailed(null, t);
  m.maybeRequestHistory(t + 500);
  assert.equal(req.length, 1, 'waits 1s after the first failure');
  m.maybeRequestHistory(t + 1000);
  assert.equal(req.length, 2);
  m.historyFailed(null, t + 1000);
  m.maybeRequestHistory(t + 2500);
  assert.equal(req.length, 2, 'then 2s');
  m.maybeRequestHistory(t + 3000);
  assert.equal(req.length, 3);
});
