import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChartModel, computeView, buildOverlay, type Measure } from '../src/core/index.ts';

const measure: Measure = (text) => text.length * 6;
const T0 = Date.UTC(2026, 11, 13, 12);
const bars = Array.from({ length: 40 }, (_, k) => ({ time: T0 + k * 300_000, open: 10, high: 12, low: 9, close: 11 }));

function setup(xray: boolean | 'click') {
  const m = new ChartModel({ timeframe: '5m', xray });
  m.setSize(900, 500, 1);
  m.setHistory(bars, '5m', false, T0 + 40 * 300_000);
  return m;
}
const overlay = (m: ChartModel) => buildOverlay(m, computeView(m, measure), T0 + 40 * 300_000, measure);
const hasXray = (m: ChartModel) => overlay(m).cmds.some((c) => c.k === 'text' && c.text.startsWith('BAR X-RAY'));

test("click mode: moving the crosshair never opens the X-ray", () => {
  const m = setup('click');
  m.setCrosshair(300, 200);
  assert.equal(hasXray(m), false);
});

test("click mode: a click opens it, it stays put, and the same bar or the close button shuts it", () => {
  const m = setup('click');
  m.select(300, 200);
  m.setCrosshair(100, 100);
  assert.equal(hasXray(m), true);
  assert.ok(overlay(m).hits.some((h) => h.id === 'xray-close'));
  m.select(300, 200);
  assert.equal(hasXray(m), false);
});

test('only one tool at a time: measuring closes the X-ray, and a click drops the measurement', () => {
  const m = setup('click');
  m.select(300, 200);
  m.beginMeasure(100);
  m.updateMeasure(400);
  m.endMeasure();
  assert.equal(m.pinned, null);
  assert.equal(hasXray(m), false);
  m.select(300, 200);
  assert.equal(m.measure, null);
  assert.equal(hasXray(m), true);
});

test('switching the X-ray off forgets the clicked bar', () => {
  const m = setup('click');
  m.select(300, 200);
  m.setOptions({ xray: false });
  assert.equal(m.pinned, null);
  m.setCrosshair(300, 200);
  assert.equal(hasXray(m), false);
});

test('the evidence boxes are explained and show full clock times', () => {
  const m = new ChartModel({ timeframe: '5m', xray: 'click', timeZone: 'UTC' });
  m.setSize(900, 500, 1);
  m.setHistory(bars, '5m', false, T0 + 40 * 300_000);
  m.setHistory(Array.from({ length: 200 }, (_, k) => ({ time: T0 + k * 60_000, open: 10, high: 12, low: 9, close: 11 })), '1m', false, T0 + 40 * 300_000);
  m.select(300, 200);
  const texts = overlay(m).cmds.flatMap((c) => (c.k === 'text' ? [c.text] : []));
  assert.ok(texts.some((t) => t.startsWith('The 5 minutes in this candle')), texts.join(' | '));
  assert.ok(texts.some((t) => /^([HL] )?\d\d:\d\d$/.test(t)), texts.join(' | '));
});
