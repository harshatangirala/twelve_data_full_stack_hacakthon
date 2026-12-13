import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChartModel } from '../src/core/index.ts';

const T0 = Date.UTC(2026, 11, 13, 12);
const bars = Array.from({ length: 200 }, (_, k) => ({ time: T0 + k * 60_000, open: 100 + k, high: 110 + k, low: 90 + k, close: 105 + k }));

function setup() {
  const m = new ChartModel({ timeframe: '1m' });
  m.setSize(900, 500, 1);
  m.setHistory(bars, '1m', false, T0 + 200 * 60_000);
  return m;
}

test('measure ends snap to the nearest open, high, low or close', () => {
  const m = setup();
  m.beginMeasure(100, 0); // far below: the low
  m.updateMeasure(400, 10_000); // far above: the high
  m.endMeasure();
  const st = m.measureStats()!;
  assert.ok(st.toIndex > st.fromIndex);
  assert.equal(st.open, m.series.bar(st.fromIndex).low);
  assert.equal(st.close, m.series.bar(st.toIndex).high);
  assert.equal(st.change, st.close - st.open);
});

test('low to high of a single candle is a measurement, a plain click is not', () => {
  const m = setup();
  m.beginMeasure(300, 0);
  m.updateMeasure(300, 10_000);
  m.endMeasure();
  assert.equal(m.measureStats()!.change, 20);
  m.beginMeasure(300, 0);
  m.endMeasure();
  assert.equal(m.measure, null);
});

test('grabbing one end moves it and leaves the other', () => {
  const m = setup();
  m.beginMeasure(100, 0);
  m.updateMeasure(400, 10_000);
  m.endMeasure();
  const kept = m.measureStats()!.close;
  m.grabMeasure('a');
  m.updateMeasure(200, 10_000);
  m.endMeasure();
  const st = m.measureStats()!;
  assert.equal(st.close, kept);
  assert.equal(st.open, m.series.bar(st.fromIndex).high);
});
