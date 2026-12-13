// Regressions for the pre-freeze review (CODEX_REVIEW.md, findings F01-F19). Each test names its finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ChartModel, computeView, buildMain, rangeStats, normalizeTime, isMissingInterval, BarSeries, SRC_HISTORY, SRC_FORMING,
  type Bar, type ChartEvents,
} from '../src/core/index.ts';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 13, 10, 0);
const measure = (text: string, size: number) => text.length * size * 0.6;
const flat = (n: number, start: number, price = 100, step = M): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ time: start + i * step, open: price, high: price + 1, low: price - 1, close: price }));

function model(tf: '1m' | '5m' = '1m'): ChartModel {
  const m = new ChartModel({ symbol: 'X', timeframe: tf });
  m.setSize(1050, 600, 1);
  return m;
}

test('F01 X-ray reads the order of extremes from minute highs and lows, not closes', () => {
  const m = model('5m');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 80, close: 101 }], '5m');
  const rows = [[100, 120, 99, 102], [102, 103, 100, 103], [103, 108, 80, 101], [101, 105, 100, 105], [105, 106, 100, 101]];
  m.setHistory(rows.map(([o, h, l, c], k) => ({ time: T0 + k * M, open: o, high: h, low: l, close: c })), '1m', false);
  const p = m.intrabar(0)!;
  assert.equal(p.source, '1m bars');
  assert.equal(p.complete, true);
  assert.equal(p.order, 'high-first', 'high 120 in minute 00, low 80 in minute 02');
  assert.equal(p.highAt, T0);
  assert.equal(p.lowAt, T0 + 2 * M);
});

test('F01 X-ray says "unknown" when both extremes sit in one minute or minutes are missing', () => {
  const m = model('5m');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 80, close: 101 }], '5m');
  m.setHistory([
    { time: T0, open: 100, high: 120, low: 80, close: 102 },
    { time: T0 + M, open: 102, high: 103, low: 100, close: 103 },
    { time: T0 + 2 * M, open: 103, high: 108, low: 99, close: 101 },
    { time: T0 + 3 * M, open: 101, high: 105, low: 100, close: 105 },
    { time: T0 + 4 * M, open: 105, high: 106, low: 100, close: 101 },
  ], '1m');
  assert.equal(m.intrabar(0)!.order, 'unknown');
  m.setHistory([{ time: T0, open: 100, high: 120, low: 99, close: 102 }, { time: T0 + 2 * M, open: 103, high: 108, low: 80, close: 101 }], '1m');
  const p = m.intrabar(0)!;
  assert.equal(p.complete, false);
  assert.equal(p.order, 'unknown', 'two scattered minutes cannot settle the order');
});

test('F03 a late history response keeps live bars that arrived while it was in flight', () => {
  const m = model();
  m.applyTick({ time: T0 + 61 * M, price: 551 }, T0 + 61 * M); // first live price before any history
  m.setHistory(flat(61, T0), '1m', true, T0 + 61 * M + 5000); // history ends at T0+60m
  const s = m.series;
  assert.equal(s.length, 62);
  assert.equal(s.t[61], T0 + 61 * M);
  assert.equal(s.c[61], 551, 'the newer live candle survives the replacement');
  // A background re-fetch of a shorter window must not drop the newest candle either.
  m.setHistory(flat(30, T0 + 31 * M), '1m', true, T0 + 61 * M + 9000);
  assert.equal(m.series.c[m.series.length - 1], 551);
});

test('F03 a live bar at the history\'s last time widens it and keeps the latest close', () => {
  const m = model();
  m.applyTick({ time: T0 + 60 * M + 1000, price: 130 }, T0 + 60 * M + 1000);
  m.setHistory(flat(61, T0), '1m', true, T0 + 60 * M + 2000);
  const s = m.series;
  assert.equal(s.length, 61);
  assert.equal(s.h[60], 130);
  assert.equal(s.c[60], 130);
  assert.equal(s.src[60], SRC_FORMING);
});

test('F13 a history page whose last bucket closed long ago is fully authoritative', () => {
  const s = new BarSeries(M);
  s.load(flat(10, T0), true, T0 + 60 * M);
  assert.equal(s.src[9], SRC_HISTORY);
  s.load(flat(10, T0), true, T0 + 9 * M + 30_000);
  assert.equal(s.src[9], SRC_FORMING, 'still inside its minute: forming');
});

test('F05 drawdown counts a bar\'s high against its own close', () => {
  const s = new BarSeries(M);
  s.load([{ time: T0, open: 100, high: 150, low: 100, close: 100 }], false);
  const r = rangeStats(s, 0, 0)!;
  assert.ok(Math.abs(r.maxDrawdownPct - (100 - 150) / 150) < 1e-12);
  assert.ok(Math.abs(r.maxRunUpPct - 0.5) < 1e-12);
});

test('F05 volatility skips returns across a hole', () => {
  const s = new BarSeries(M);
  const mk = (k: number, c: number): Bar => ({ time: T0 + k * M, open: c, high: c, low: c, close: c });
  s.load([mk(0, 100), mk(1, 110), mk(2, 100)], false);
  const a = rangeStats(s, 0, 2)!.realizedVolPct;
  s.load([mk(0, 100), mk(1, 110), mk(50, 100)], false);
  const b = rangeStats(s, 0, 2)!.realizedVolPct;
  assert.ok(Number.isFinite(a));
  assert.ok(Number.isNaN(b), 'one adjacent return is not enough: no number rather than a wrong one');
});

test('F08 switching symbol resets a manual price scale', () => {
  const m = model();
  m.setHistory(flat(50, T0, 110));
  computeView(m, measure);
  m.scalePrice(1.2);
  assert.equal(m.priceAuto, false);
  m.setSymbol('Y');
  assert.equal(m.priceAuto, true);
  assert.equal(m.manualRange, null);
  m.setHistory(flat(50, T0, 1.01));
  const v = computeView(m, measure);
  assert.ok(v.range.min < 1.01 && v.range.max > 1.01, 'the new instrument is on screen');
});

test('F09 an empty history answer backs off instead of asking every frame', () => {
  const m = model();
  const req: Array<ChartEvents['requestHistory']> = [];
  m.events.on('requestHistory', (r) => req.push(r));
  let now = 1_000_000;
  m.maybeRequestHistory(now);
  m.setHistory([], '1m', true, now);
  for (let k = 0; k < 30; k++) m.maybeRequestHistory((now += 16));
  assert.equal(req.length, 1, 'no request storm inside the backoff');
  m.maybeRequestHistory((now += 1500));
  assert.equal(req.length, 2, 'retried after the backoff');
});

test('F12 continuous markets show every absent interval; session markets treat long ones as closures', () => {
  assert.equal(isMissingInterval(121 * M, M, true), true);
  assert.equal(isMissingInterval(121 * M, M, false), false);
  assert.equal(isMissingInterval(3 * M, M, false), true);
  assert.equal(isMissingInterval(3 * 86_400_000, 86_400_000, true), true);
  assert.equal(isMissingInterval(3 * 86_400_000, 86_400_000, false), false);
  const m = new ChartModel({ symbol: 'BTC/USD', timeframe: '1m', continuous: true });
  m.setSize(1050, 600, 1);
  m.setHistory([...flat(20, T0), ...flat(20, T0 + 140 * M)]);
  m.fitContent();
  const v = computeView(m, measure);
  assert.equal(v.gaps.length, 1);
  assert.equal(m.integrity().gapsVisible, 1);
});

test('F17 a flat series gets distinct axis labels', () => {
  const m = model();
  m.setHistory(Array.from({ length: 200 }, (_, i) => ({ time: T0 + i * M, open: 1, high: 1, low: 1, close: 1 })));
  const v = computeView(m, measure);
  const labels = buildMain(m, v).filter((c) => c.k === 'text' && /^\d/.test((c as { text: string }).text)).map((c) => (c as { text: string }).text);
  assert.ok(labels.length >= 3);
  assert.equal(new Set(labels).size, labels.length, labels.join(' '));
});

test('F19 millisecond times in 2000 are not mistaken for seconds; seconds still convert', () => {
  assert.equal(normalizeTime(946_684_800_000), 946_684_800_000);
  assert.equal(normalizeTime(1_765_000_000), 1_765_000_000_000);
});

test('F19 pushBar ignores a bar with a non-finite field', () => {
  const m = model();
  m.setHistory(flat(10, T0));
  m.pushBar({ time: NaN, open: 1, high: 1, low: 1, close: 1 });
  m.pushBar({ time: T0 + 10 * M, open: 1, high: Infinity, low: 1, close: 1 });
  assert.equal(m.series.length, 10);
});

test('F18 the bar cap holds on every ingestion path and paging stops at it', () => {
  const m = new ChartModel({ symbol: 'X', timeframe: '1m', maxBars: 1000 });
  m.setSize(1050, 600, 1);
  m.setHistory(flat(1100, T0 + 300 * M));
  assert.equal(m.series.length, 1000);
  m.prependHistory(flat(200, T0 + 100 * M));
  assert.equal(m.series.length, 1000);
  const req: Array<ChartEvents['requestHistory']> = [];
  m.events.on('requestHistory', (r) => req.push(r));
  m.fitContent();
  m.maybeRequestHistory(Date.now());
  assert.equal(req.length, 0);
});

test('F15 measure mode changes are announced so a toolbar button can follow the M key', () => {
  const m = model();
  const seen: boolean[] = [];
  m.events.on('mode', (e) => seen.push(e.measure));
  m.setMeasureMode(true);
  m.setMeasureMode(true);
  m.setMeasureMode(false);
  assert.deepEqual(seen, [true, false]);
});

test('F04 tie rule: without a provider id, a repeat of the same stamp and price is a replay (documented)', () => {
  const m = model();
  m.setHistory(flat(5, T0));
  const t = T0 + 5 * M;
  assert.equal(m.applyTick({ time: t, price: 100 }, t), 'applied');
  assert.equal(m.applyTick({ time: t, price: 101 }, t), 'applied');
  assert.equal(m.applyTick({ time: t, price: 100 }, t), 'duplicate');
  // With a provider id the same price is a new event and the close follows it.
  assert.equal(m.applyTick({ time: t, price: 100, id: 'trade-3' }, t), 'applied');
  assert.equal(m.series.c[m.series.length - 1], 100);
});

test('describe() is a JSON summary of the view for agents: no raw series, plain numbers and ISO times', () => {
  const m = model();
  m.setHistory(flat(300, T0));
  m.addIndicator('ema', 20);
  m.setCrosshair(500, 200);
  const d = m.describe(T0 + 300 * M);
  const json = JSON.stringify(d);
  assert.deepEqual(JSON.parse(json), d, 'round-trips through JSON');
  assert.equal(d.symbol, 'X');
  assert.ok(d.view && d.view.bars > 0 && d.view.bars < 300, 'summarises the visible window only');
  assert.ok(d.hover && typeof d.hover.time === 'string');
  assert.ok(json.length < 4000, 'a summary, not the series');
  assert.ok(Array.isArray(d.notes));
});

test('hollow candles: rising closes with close >= open are outlined, not filled', () => {
  const m = new ChartModel({ symbol: 'X', timeframe: '1m', chartType: 'hollow' });
  m.setSize(800, 400, 1);
  m.setHistory(Array.from({ length: 40 }, (_, i) => ({ time: T0 + i * M, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i })));
  const cmds = buildMain(m, computeView(m, measure));
  const filled = cmds.filter((c) => c.k === 'rects').reduce((n, c) => n + (c as { data: number[] }).data.length / 4, 0);
  assert.equal(filled, 0, 'every bar is up and closes above its open: all hollow');
  m.setOptions({ chartType: 'candles' });
  const cmds2 = buildMain(m, computeView(m, measure));
  assert.ok(cmds2.some((c) => c.k === 'rects'));
});
