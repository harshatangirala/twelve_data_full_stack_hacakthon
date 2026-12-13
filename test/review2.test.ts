// Regressions for the second review (CODEX_REVIEW_2.md, numbered findings) and for the phone layout work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChartModel, computeView, buildMain, buildOverlay, type Bar, type ChartEvents } from '../src/core/index.ts';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 13, 10, 0);
const measure = (text: string, size: number) => text.length * size * 0.6;
const flat = (n: number, start: number, price = 100, step = M): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ time: start + i * step, open: price, high: price + 1, low: price - 1, close: price }));

function model(tf: '1m' | '5m' = '1m', w = 1050, h = 600, continuous = true): ChartModel {
  const m = new ChartModel({ symbol: 'X', timeframe: tf, continuous });
  m.setSize(w, h, 1);
  return m;
}
const centreTime = (m: ChartModel): number => {
  const d = m.describe(T0);
  return Date.parse(d.view!.to);
};

test('#2 reloading history does not move a panned view', () => {
  const m = model();
  m.setHistory(flat(600, T0), '1m', false);
  m.pan(900);
  const before = centreTime(m);
  m.setHistory(flat(700, T0 - 100 * M), '1m', false); // same data, older page added in front
  assert.equal(centreTime(m), before);
});

test('#2 a healed bar survives a stale history page', () => {
  const m = model();
  m.setHistory(flat(1, T0), '1m', false);
  m.applyTick({ time: T0 + M, price: 101 }, T0 + M);
  m.applyTick({ time: T0 + 3 * M, price: 103 }, T0 + 3 * M);
  m.applyBackfill(flat(1, T0 + 2 * M, 102), '1m', T0 + 4 * M);
  assert.equal(m.series.length, 4);
  m.setHistory(flat(1, T0), '1m', false);
  assert.equal(m.series.length, 4, 'ticks and the healed minute are still there');
  assert.equal(m.series.c[2], 102);
});

test('#2 a tick stamped exactly at the bucket open still owns the close', () => {
  const m = model();
  m.applyTick({ time: T0 + 5 * M, price: 130 }, T0 + 5 * M);
  m.setHistory(flat(6, T0, 101), '1m', true, T0 + 5 * M + 1000);
  assert.equal(m.series.c[5], 130);
  assert.equal(m.series.h[5], 130);
});

test('#4 live-built minutes never prove which extreme came first', () => {
  const m = model('5m');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 80, close: 100 }], '5m', false);
  m.applyTick({ time: T0, price: 100 }, T0); // creates nothing in an unloaded 1m series
  m.setHistory(flat(1, T0 - M), '1m', false);
  [120, 100, 80, 100, 100].forEach((p, k) => m.applyTick({ time: T0 + k * M + 1, price: p, id: `t${k}` }, T0 + k * M + 1));
  const x = m.intrabar(0)!;
  assert.notEqual(x.source === '1m bars' && x.complete, true);
});

test('#4 a price that arrived late withdraws the arrival-order claim', () => {
  const m = model('5m');
  m.setHistory([{ time: T0 - 5 * M, open: 100, high: 100, low: 100, close: 100 }], '5m', false);
  m.applyTick({ time: T0 + 1000, price: 100 }, T0 + 1000);
  m.applyTick({ time: T0 + M, price: 80 }, T0 + M);
  m.applyTick({ time: T0 + 2000, price: 120 }, T0 + M + 1); // late
  const x = m.intrabar(1)!;
  assert.equal(x.source, 'ticks');
  assert.equal(x.order, 'unknown');
  assert.equal(x.reason, 'a price arrived late');
});

test('#5 a failed older page on another timeframe can be requested again', () => {
  const m = model();
  const req: Array<ChartEvents['requestHistory']> = [];
  m.events.on('requestHistory', (r) => req.push(r));
  m.setHistory(flat(100, T0), '1m', false);
  m.fitContent();
  m.maybeRequestHistory(1);
  assert.equal(req.length, 1);
  m.setTimeframe('5m');
  m.historyFailed(req[0].before, 2, '1m');
  m.setTimeframe('1m');
  m.fitContent();
  m.maybeRequestHistory(3);
  assert.equal(req.filter((r) => r.timeframe === '1m').length, 2);
});

test('#8 a stationary crosshair follows the bar under it; one left outside the plot is cleared', () => {
  const m = model();
  m.setHistory(flat(200, T0), '1m', false);
  m.setCrosshair(900, 300);
  const i = m.crosshair!.index;
  m.applyTick({ time: T0 + 200 * M, price: 100 }, T0 + 200 * M);
  assert.equal(m.crosshair!.index, i + 1);
  m.setSize(500, 600, 1);
  assert.equal(m.crosshair, null);
});

test('#11 describe() survives an unprintable time and a zero previous close', () => {
  const m = model();
  m.setHistory([{ time: T0, open: 0, high: 0, low: 0, close: 0 }, { time: T0 + M, open: 1, high: 1, low: 1, close: 1 }, { time: 9e15, open: 1, high: 1, low: 1, close: 1 }], '1m', false);
  assert.equal(m.series.length, 2);
  assert.equal(m.describe(T0).last!.changePct, 0);
});

test('#12 on a session market a long closure is not reported as a feed gap', () => {
  const m = model('1m', 1050, 600, false);
  const gaps: Array<ChartEvents['gap']> = [];
  m.events.on('gap', (g) => gaps.push(g));
  m.setHistory(flat(10, T0), '1m', false);
  m.applyTick({ time: T0 + 200 * M, price: 100 }, T0 + 200 * M);
  assert.equal(gaps.length, 0);
  assert.equal(m.integrity().gapsDetected, 0);
});

test('resetView returns to the live edge at default zoom with an automatic price scale', () => {
  const m = model();
  m.setHistory(flat(600, T0), '1m', false);
  const spacing = m.ts.spacing;
  m.zoomAt(100, 3);
  m.pan(2000);
  m.scalePrice(2);
  m.setCrosshair(10, 10);
  m.resetView();
  assert.equal(m.ts.spacing, spacing);
  assert.equal(m.ts.following, true);
  assert.equal(m.priceAuto, true);
  assert.equal(m.crosshair, null);
});

test('phones: the X-ray card is drawn on a 390px-wide chart and stays inside it', () => {
  const m = model('5m', 390, 320);
  m.setHistory(flat(100, T0, 100, 5 * M), '5m', false);
  m.setHistory(flat(500, T0), '1m', false);
  computeView(m, measure);
  m.setCrosshair(160, 100);
  const view = computeView(m, measure);
  buildMain(m, view);
  const { cmds } = buildOverlay(m, view, T0, measure);
  const title = cmds.find((c) => c.k === 'text' && c.text.startsWith('BAR X-RAY')) as { x: number; y: number } | undefined;
  assert.ok(title, 'card is shown');
  assert.ok(title!.x >= 0 && title!.x < 390 && title!.y > 0 && title!.y < 320);
});

test('evidence strip: H and L are marked only when official minutes prove the order', () => {
  const m = model('5m');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 80, close: 100 }], '5m', false);
  const mins = [[100, 101, 80], [100, 120, 99], [100, 101, 99], [100, 101, 99], [100, 101, 99]].map(([o, h, l], k) => ({ time: T0 + k * M, open: o, high: h, low: l, close: 100 }));
  m.setHistory(mins, '1m', false);
  assert.deepEqual(m.intrabarEvidence(0)!.map((c) => [c.status, c.mark ?? '']), [['official', 'L'], ['official', 'H'], ['official', ''], ['official', ''], ['official', '']]);
  m.setCrosshair(m.plotW - 10, 100);
  assert.equal(m.describe(T0).hover!.evidence!.length, 5);
});

test('evidence strip: a missing or live-built minute is labelled and nothing is highlighted', () => {
  const m = model('5m');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 80, close: 100 }], '5m', false);
  m.setHistory([{ time: T0, open: 100, high: 101, low: 80, close: 100 }, { time: T0 + M, open: 100, high: 120, low: 99, close: 100 }], '1m', false);
  m.applyTick({ time: T0 + 3 * M, price: 100 }, T0 + 3 * M);
  const cells = m.intrabarEvidence(0)!;
  assert.deepEqual(cells.map((c) => c.status), ['official', 'official', 'missing', 'provisional', 'missing']);
  assert.ok(cells.every((c) => !c.mark));
  assert.equal(m.intrabar(0)!.order, 'unknown');
});
