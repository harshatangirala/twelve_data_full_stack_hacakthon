// Lifecycle harness: proves destroy() releases every listener, observer, timer and animation frame.
// It counts live resources by wrapping the browser APIs, then mounts, abuses and destroys charts N times.
import { createChart, TIMEFRAMES, type Bar, type ChartApi } from '../src/index.ts';

type Counter = { added: number; removed: number };
const live = {
  listeners: { added: 0, removed: 0 } as Counter,
  intervals: { added: 0, removed: 0 } as Counter,
  frames: new Set<number>(),
  observers: { added: 0, removed: 0 } as Counter,
  media: { added: 0, removed: 0 } as Counter,
};

// ---- instrument the platform (only inside this page)
const listenerKeys = new Map<string, number>();
const ids = new WeakMap<object, number>();
let idSeq = 0;
const idOf = (o: object): number => {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = ++idSeq));
  return id;
};
const keyOf = (t: object, type: string, fn: object, cap: unknown): string => {
  const c = typeof cap === 'boolean' ? cap : !!(cap as { capture?: boolean } | undefined)?.capture;
  return `${idOf(t)}|${type}|${idOf(fn)}|${c}`;
};

const origAdd = EventTarget.prototype.addEventListener;
const origRemove = EventTarget.prototype.removeEventListener;
let tracking = false;
EventTarget.prototype.addEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
  if (tracking && fn) {
    const k = keyOf(this, type, fn, opts);
    if (!listenerKeys.has(k)) {
      listenerKeys.set(k, 1);
      live.listeners.added++;
    }
  }
  return origAdd.call(this, type, fn, opts);
};
EventTarget.prototype.removeEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
  if (tracking && fn) {
    const k = keyOf(this, type, fn, opts);
    if (listenerKeys.delete(k)) live.listeners.removed++;
  }
  return origRemove.call(this, type, fn, opts);
};

const origSetInterval = window.setInterval.bind(window);
const origClearInterval = window.clearInterval.bind(window);
const liveIntervals = new Set<number>();
window.setInterval = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => {
  const id = origSetInterval(fn, ms, ...a);
  if (tracking) {
    liveIntervals.add(id);
    live.intervals.added++;
  }
  return id;
}) as typeof window.setInterval;
window.clearInterval = ((id?: number) => {
  if (id !== undefined && liveIntervals.delete(id)) live.intervals.removed++;
  origClearInterval(id);
}) as typeof window.clearInterval;

// One-shot timers (the touch long-press uses one): pending ones after destroy would be a leak too.
const origSetTimeout = window.setTimeout.bind(window);
const origClearTimeout = window.clearTimeout.bind(window);
const liveTimeouts = new Set<number>();
let timeoutsAdded = 0;
window.setTimeout = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => {
  let id = 0;
  const track = tracking;
  id = origSetTimeout((...args: unknown[]) => {
    liveTimeouts.delete(id);
    if (typeof fn === 'function') (fn as (...x: unknown[]) => void)(...args);
  }, ms, ...a);
  if (track) {
    liveTimeouts.add(id);
    timeoutsAdded++;
  }
  return id;
}) as typeof window.setTimeout;
window.clearTimeout = ((id?: number) => {
  if (id !== undefined) liveTimeouts.delete(id);
  origClearTimeout(id);
}) as typeof window.clearTimeout;

const origRaf = window.requestAnimationFrame.bind(window);
const origCaf = window.cancelAnimationFrame.bind(window);
window.requestAnimationFrame = (cb: FrameRequestCallback) => {
  const id = origRaf((t) => {
    live.frames.delete(id);
    cb(t);
  });
  if (tracking) live.frames.add(id);
  return id;
};
window.cancelAnimationFrame = (id: number) => {
  live.frames.delete(id);
  origCaf(id);
};

const OrigRO = window.ResizeObserver;
window.ResizeObserver = class extends OrigRO {
  private on = false;
  constructor(cb: ResizeObserverCallback) {
    super(cb);
    if (tracking) {
      this.on = true;
      live.observers.added++;
    }
  }
  disconnect(): void {
    if (this.on) {
      this.on = false;
      live.observers.removed++;
    }
    super.disconnect();
  }
};

// ---- synthetic workload
function makeBars(n: number, start: number, step: number): Bar[] {
  const out: Bar[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p;
    p = Math.max(1, p + (Math.sin(i / 7) + (Math.random() - 0.5)) * 0.8);
    out.push({ time: start + i * step, open: o, high: Math.max(o, p) + Math.random(), low: Math.min(o, p) - Math.random(), close: p, volume: 1000 + Math.random() * 500 });
  }
  return out;
}

const host = document.getElementById('host')!;
const out = document.getElementById('out')!;
const log = (s: string, cls = ''): void => {
  const d = document.createElement('div');
  d.textContent = s;
  if (cls) d.className = cls;
  out.appendChild(d);
};
const nextFrame = (): Promise<void> => new Promise((r) => origRaf(() => r()));

function pointer(el: Element, type: string, x: number, y: number, extra: PointerEventInit = {}): void {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + x, clientY: r.top + y, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: type === 'pointerup' ? 0 : 1, ...extra }));
}

async function cycle(i: number): Promise<void> {
  const div = document.createElement('div');
  div.style.cssText = 'width:640px;height:360px;position:relative';
  host.appendChild(div);
  const chart: ChartApi = createChart(div, { symbol: 'TEST', timeframe: '1m' });
  const now = Date.now();
  const step = 60_000;
  chart.setHistory(makeBars(800, now - 800 * step, step));
  chart.addIndicator('ema', 20);
  await nextFrame();
  // Live ticks with duplicates and out-of-order deliveries.
  for (let k = 0; k < 50; k++) {
    const t = now + k * 900;
    chart.pushTick({ time: t, price: 100 + Math.sin(k) });
    if (k % 5 === 0) chart.pushTick({ time: t, price: 100 + Math.sin(k) });
    if (k % 7 === 0) chart.pushTick({ time: t - 120_000, price: 99 });
  }
  const canvas = div.querySelector('canvas:last-of-type') ?? div;
  pointer(canvas, 'pointermove', 200, 120);
  pointer(canvas, 'pointerdown', 300, 150);
  pointer(canvas, 'pointermove', 250, 140);
  pointer(canvas, 'pointerup', 250, 140);
  canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: 300, clientY: 150 }));
  div.style.width = `${500 + (i % 3) * 100}px`;
  chart.resize();
  chart.setTimeframe(TIMEFRAMES[i % TIMEFRAMES.length]);
  chart.setMeasureMode(true);
  await nextFrame();
  if (i % 2 === 1) {
    // Destroy in the middle of a touch long-press: its pending timer must be cancelled too.
    chart.setMeasureMode(false);
    pointer(canvas, 'pointerdown', 220, 120, { pointerType: 'touch', pointerId: 7 });
  }
  chart.destroy();
  if (div.childElementCount !== 0) emptyHostFailures++;
  chart.destroy(); // idempotent
  chart.pushTick({ time: now + 99_000, price: 1 }); // no-op after destroy, must not throw or schedule work
  div.remove();
}

let emptyHostFailures = 0;
let running = false;

async function run(n: number): Promise<void> {
  if (running) return; // overlapping runs would share the counters
  running = true;
  out.textContent = '';
  emptyHostFailures = 0;
  liveTimeouts.clear();
  timeoutsAdded = 0;
  for (const c of Object.values(live)) if ('added' in c) (c.added = 0), (c.removed = 0);
  listenerKeys.clear();
  liveIntervals.clear();
  live.frames.clear();
  const heap0 = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  tracking = true;
  const t0 = performance.now();
  for (let i = 0; i < n; i++) await cycle(i);
  await nextFrame();
  await nextFrame();
  tracking = false;
  const ms = performance.now() - t0;
  const leaks = {
    listeners: live.listeners.added - live.listeners.removed,
    intervals: live.intervals.added - live.intervals.removed,
    frames: live.frames.size,
    timeouts: liveTimeouts.size,
    observers: live.observers.added - live.observers.removed,
    canvases: host.querySelectorAll('canvas').length,
    hostsNotEmpty: emptyHostFailures,
  };
  log(`${n} mount → feed → interact → resize → switch TF → destroy cycles in ${ms.toFixed(0)} ms`);
  log(`listeners  added ${live.listeners.added}, removed ${live.listeners.removed}, live ${leaks.listeners}`);
  log(`intervals  added ${live.intervals.added}, cleared ${live.intervals.removed}, live ${leaks.intervals}`);
  log(`timeouts   created ${timeoutsAdded}, pending after destroy ${leaks.timeouts}`);
  log(`rAF        pending after destroy ${leaks.frames}`);
  log(`observers  created ${live.observers.added}, disconnected ${live.observers.removed}, live ${leaks.observers}`);
  log(`canvases   left in DOM ${leaks.canvases} · host elements not empty right after destroy() ${leaks.hostsNotEmpty}`);
  const heap1 = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  if (heap0 && heap1) log(`JS heap    ${(heap0 / 1048576).toFixed(1)} MB → ${(heap1 / 1048576).toFixed(1)} MB (GC-dependent, indicative only)`);
  const ok = Object.values(leaks).every((v) => v === 0);
  log(ok ? 'PASS: zero tracked resources left after destroy() (listeners, intervals, timeouts, frames, observers, DOM nodes)' : 'FAIL: something survived destroy()', ok ? 'pass' : 'fail');
  document.title = ok ? 'PASS · lifecycle harness' : 'FAIL · lifecycle harness';
  (window as unknown as { harnessResult: unknown }).harnessResult = { ok, n, leaks, ms };
  running = false;
}

document.getElementById('run')!.onclick = () => run(Number((document.getElementById('n') as HTMLInputElement).value) || 50);
const n0 = Number(new URLSearchParams(location.search).get("n")) || 60;
(document.getElementById("n") as HTMLInputElement).value = String(n0);
run(n0);
