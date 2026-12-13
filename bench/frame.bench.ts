// Headless frame-build cost: the core builds display lists without a DOM, so it can be timed in Node.
import { ChartModel, computeView, buildMain, buildOverlay, type Bar } from '../src/core/index.ts';

const measure = (t: string, size: number) => t.length * size * 0.6;
function bars(n: number): Bar[] {
  const out: Bar[] = [];
  let p = 48_000;
  const t0 = Date.UTC(2026, 0, 1);
  for (let i = 0; i < n; i++) {
    const o = p;
    p += (Math.sin(i / 50) + Math.cos(i / 7)) * 8 + (i % 13) - 6;
    out.push({ time: t0 + i * 60_000, open: o, high: Math.max(o, p) + 5, low: Math.min(o, p) - 5, close: p, volume: 100 + (i % 50) });
  }
  return out;
}
function run(label: string, n: number, spacing: number): void {
  const m = new ChartModel({ symbol: 'BENCH', timeframe: '1m', barSpacing: spacing, maxBars: 200_000 });
  m.setSize(1600, 800, 2);
  m.setHistory(bars(n));
  m.addIndicator('ema', 20);
  m.addIndicator('ema', 50);
  for (let i = 0; i < 20; i++) buildMain(m, computeView(m, measure)); // warm-up
  const N = 200;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    m.applyTick({ time: m.series.lastTime + 1000 + i, price: 48_000 + i }, 0);
    const v = computeView(m, measure);
    buildMain(m, v);
    buildOverlay(m, v, Date.now(), measure);
  }
  const ms = (performance.now() - t0) / N;
  const v = computeView(m, measure);
  console.log(`${label.padEnd(34)} ${String(n).padStart(7)} bars  visible ${String(v.to - v.from + 1).padStart(6)}  ${ms.toFixed(3)} ms / tick+frame`);
}
run('default zoom (9 px/bar)', 50_000, 9);
run('zoomed out, LOD (0.5 px/bar)', 50_000, 0.5);
run('zoomed out, LOD (0.5 px/bar)', 150_000, 0.5);
