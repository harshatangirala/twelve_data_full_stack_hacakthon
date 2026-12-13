// Tick ingest rules: duplicates, out-of-order, late inserts, stale, authoritative history, settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Instrument, SRC_BACKFILL, SRC_HISTORY, type Bar } from '../src/core/index.ts';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 13, 9, 0);

function bars(n: number, start = T0, step = M): Bar[] {
  return Array.from({ length: n }, (_, i) => ({ time: start + i * step, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i }));
}
const ohlc = (inst: Instrument, i: number) => {
  const s = inst.get('1m');
  return [s.o[i], s.h[i], s.l[i], s.c[i]];
};

test('exact duplicates are dropped and counted', () => {
  const inst = new Instrument('X');
  inst.get('1m');
  assert.equal(inst.applyTick({ time: T0 + 1000, price: 10 }, T0).status, 'applied');
  assert.equal(inst.applyTick({ time: T0 + 1000, price: 10 }, T0).status, 'duplicate');
  assert.equal(inst.applyTick({ time: T0 + 1000, price: 10.5 }, T0).status, 'applied', 'same time, new price is a new event');
  assert.equal(inst.stats.duplicates, 1);
  assert.equal(inst.get('1m').length, 1);
});

test('provider ids take precedence for dedupe', () => {
  const inst = new Instrument('X');
  inst.get('1m');
  inst.applyTick({ time: T0 + 1000, price: 10, id: 'a' }, T0);
  assert.equal(inst.applyTick({ time: T0 + 2500, price: 10, id: 'a' }, T0).status, 'duplicate');
});

test('out-of-order ticks inside a bar keep the true open and close', () => {
  const inst = new Instrument('X');
  inst.get('1m');
  inst.applyTick({ time: T0 + 30_000, price: 12 }, T0);
  inst.applyTick({ time: T0 + 50_000, price: 11 }, T0); // latest so far: close
  inst.applyTick({ time: T0 + 10_000, price: 9 }, T0); // late, earliest: becomes the open
  inst.applyTick({ time: T0 + 40_000, price: 13 }, T0); // late, middle: only the high
  assert.deepEqual(ohlc(inst, 0), [9, 13, 9, 11]);
  assert.equal(inst.stats.outOfOrder, 2);
  assert.equal(inst.stats.lateMerged, 2);
});

test('OHLC is independent of arrival order (property test, 300 shuffles)', () => {
  const ticks = Array.from({ length: 40 }, (_, i) => ({ time: T0 + i * 7_919, price: 100 + Math.sin(i * 1.7) * 5 + (i % 3) }));
  // One closed history bar well before the ticks defines the loaded window (ticks before a window are stale by rule).
  const anchor: Bar[] = [{ time: T0 - 10 * M, open: 1, high: 1, low: 1, close: 1 }];
  const fresh = (name: string): Instrument => {
    const inst = new Instrument(name);
    inst.setHistory('1m', anchor, false);
    inst.setHistory('5m', anchor, false);
    return inst;
  };
  const ref = fresh('R');
  for (const t of ticks) ref.applyTick(t, 0);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 300; k++) {
    const shuffled = [...ticks].sort(() => rnd() - 0.5);
    const inst = fresh('S');
    for (const t of shuffled) inst.applyTick(t, 0);
    for (const tf of ['1m', '5m'] as const) {
      const a = ref.get(tf);
      const b = inst.get(tf);
      assert.equal(b.length, a.length);
      for (let i = 0; i < a.length; i++) {
        assert.deepEqual([b.t[i], b.o[i], b.h[i], b.l[i], b.c[i]], [a.t[i], a.o[i], a.h[i], a.l[i], a.c[i]], `${tf} bar ${i} shuffle ${k}`);
      }
    }
  }
});

test('a late tick for a missing interval is inserted in place, never appended', () => {
  const inst = new Instrument('X');
  inst.setHistory('1m', bars(3));
  const out1 = inst.applyTick({ time: T0 + 5 * M + 1000, price: 50 }, 0);
  assert.equal(out1.changes[0].kind, 'append');
  assert.equal(out1.changes[0].missing, 2, 'bars 3 and 4 missing');
  assert.equal(inst.stats.gapsDetected, 1);
  const out2 = inst.applyTick({ time: T0 + 3 * M + 5000, price: 40 }, 0);
  assert.equal(out2.changes[0].kind, 'insert');
  const s = inst.get('1m');
  assert.deepEqual(Array.from(s.t.subarray(0, s.length)), [T0, T0 + M, T0 + 2 * M, T0 + 3 * M, T0 + 5 * M]);
});

test('ticks older than the loaded window are stale; history bars are authoritative', () => {
  const inst = new Instrument('X');
  inst.setHistory('1m', bars(5, T0 + 10 * M));
  assert.equal(inst.applyTick({ time: T0, price: 1 }, 0).status, 'stale');
  const before = ohlc(inst, 1);
  const out = inst.applyTick({ time: T0 + 11 * M + 5, price: 999 }, 0);
  assert.equal(out.changes[0].kind, 'ignored');
  assert.deepEqual(ohlc(inst, 1), before, 'closed history bar untouched');
  // the newest history bar may still be forming: ticks extend it
  inst.applyTick({ time: T0 + 14 * M + 50_000, price: 500 }, 0);
  assert.equal(inst.get('1m').h[4], 500);
});

test('invalid ticks are rejected without touching data', () => {
  const inst = new Instrument('X');
  inst.get('1m');
  for (const t of [{ time: NaN, price: 1 }, { time: T0, price: NaN }, { time: T0, price: -3 }, { time: T0, price: 0 }]) {
    assert.equal(inst.applyTick(t, 0).status, 'invalid');
  }
  assert.equal(inst.get('1m').length, 0);
  assert.equal(inst.stats.invalid, 4);
});

test('seconds and milliseconds timestamps land in the same bucket', () => {
  const inst = new Instrument('X');
  inst.get('1m');
  inst.applyTick({ time: (T0 + 5000) / 1000, price: 1 }, 0);
  inst.applyTick({ time: T0 + 6000, price: 2 }, 0);
  assert.equal(inst.get('1m').length, 1);
});

test('backfill heals missing bars and settles live ones', () => {
  const inst = new Instrument('X');
  inst.setHistory('1m', bars(2));
  inst.applyTick({ time: T0 + 2 * M + 1000, price: 102 }, 0); // live bar 2
  inst.applyTick({ time: T0 + 4 * M + 1000, price: 104 }, 0); // live bar 4, bar 3 missing
  const r = inst.mergeBackfill('1m', bars(5), T0 + 4 * M + 2000);
  assert.equal(r.inserted.length, 1, 'bar 3 healed');
  assert.equal(r.settled, 2, 'forming history bar 1 and live bar 2 settled');
  const s = inst.get('1m');
  assert.equal(s.length, 5);
  assert.equal(s.src[3], SRC_BACKFILL);
  assert.equal(s.src[2], SRC_HISTORY);
  assert.deepEqual([s.o[2], s.h[2], s.l[2], s.c[2]], [102, 103, 101, 102.5], 'official aggregate wins');
  assert.equal(s.c[4], 104, 'forming bar keeps its live close');
  // a late tick for a settled bar is ignored
  assert.equal(inst.applyTick({ time: T0 + 2 * M + 3000, price: 1e6 }, 0).changes[0].kind, 'ignored');
});

test('history reload repairs bad bars (NaN, high < low, unsorted, duplicates)', () => {
  const inst = new Instrument('X');
  const bad: Bar[] = [
    { time: T0 + M, open: 2, high: 1, low: 3, close: 2 },
    { time: T0, open: 1, high: 2, low: 0.5, close: 1.5 },
    { time: T0 + M, open: 2, high: 4, low: 1, close: 3 },
    { time: T0 + 2 * M, open: NaN, high: 1, low: 1, close: 1 },
  ];
  inst.setHistory('1m', bad);
  const s = inst.get('1m');
  assert.equal(s.length, 2);
  assert.deepEqual([s.o[1], s.h[1], s.l[1], s.c[1]], [2, 4, 1, 3], 'last duplicate wins');
});

test('backfill after the last bar (outage) appends and counts as healed; fillMissing=false leaves holes', () => {
  const inst = new Instrument('X');
  inst.setHistory('1m', bars(3));
  const r = inst.mergeBackfill('1m', bars(6), T0 + 10 * M);
  assert.equal(r.inserted.length, 3);
  assert.equal(inst.get('1m').length, 6);
  const inst2 = new Instrument('Y');
  inst2.setHistory('1m', bars(3));
  const r2 = inst2.mergeBackfill('1m', bars(6), T0 + 10 * M, false);
  assert.equal(r2.inserted.length, 0);
  assert.equal(inst2.get('1m').length, 3);
});

test('settlement remembers what the live candle said', () => {
  const inst = new Instrument('X');
  inst.setHistory('1m', bars(2));
  inst.applyTick({ time: T0 + 2 * M + 1000, price: 102 }, 0);
  inst.applyTick({ time: T0 + 3 * M + 1000, price: 103 }, 0);
  const r = inst.mergeBackfill('1m', bars(3), T0 + 3 * M + 2000);
  assert.equal(r.corrected, 1);
  assert.deepEqual(inst.corrections.get('1m')?.get(T0 + 2 * M), [102, 102, 102, 102]);
});
