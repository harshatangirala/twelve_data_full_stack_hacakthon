// Demo app: wires the library to our server (history over REST, live ticks over WebSocket).
// This file is the "host". The chart itself knows nothing about Twelve Data, sockets or this DOM.
import { createChart, FeedClient, withChaos, TIMEFRAMES, TIMEFRAME_MS, type Bar, type TimeframeId, type FeedClientStatus } from '../src/index.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

let symbol = params.get('symbol') ?? 'BTC/USD';
let tf = (params.get('tf') as TimeframeId) ?? '1m';
if (!TIMEFRAMES.includes(tf)) tf = '1m';

const chart = createChart($('chart'), { symbol, timeframe: tf, sourceLabel: 'Twelve Data · live', historyChunk: 600 });
const indicators: Record<string, string> = { ema20: chart.addIndicator('ema', 20) };

// ------------------------------------------------------------------ history over REST (key stays server-side)

async function fetchBars(sym: string, timeframe: TimeframeId, count: number, before?: number | null, start?: number | null): Promise<Bar[]> {
  const q = new URLSearchParams({ symbol: sym, tf: timeframe, count: String(count) });
  if (before) q.set('before', String(before));
  if (start) q.set('start', String(start));
  const res = await fetch(`/api/history?${q}`);
  const body = (await res.json()) as { bars?: Bar[]; error?: string };
  if (!res.ok || !body.bars) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.bars;
}

chart.on('requestHistory', async ({ symbol: sym, timeframe, before, count }) => {
  try {
    const bars = await fetchBars(sym, timeframe, count, before);
    if (sym !== symbol) return;
    if (before === null) {
      chart.setHistory(bars, { timeframe });
      // Bar X-ray on higher timeframes reads the 1-minute path inside each bar.
      if (timeframe !== '1m') fetchBars(sym, '1m', 5000).then((b) => sym === symbol && chart.setHistory(b, { timeframe: '1m' })).catch(() => {});
    } else {
      const added = chart.prependHistory(bars, { timeframe, exhausted: bars.length === 0 });
      if (added) toast(`Loaded ${added} older ${timeframe} bars`);
    }
  } catch (err) {
    chart.historyFailed(before);
    toast(`History failed: ${(err as Error).message}`);
  }
});

// ------------------------------------------------------------------ live stream with fault injection underneath

const chaos = withChaos((url) => new WebSocket(url) as never, { setTimeout: (f, ms) => window.setTimeout(f, ms), clearTimeout: (id) => window.clearTimeout(id as number) });
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const tickTimes: number[] = [];
let lastTickWall = 0;

const feed = new FeedClient({
  url: wsUrl,
  symbols: [symbol],
  socketFactory: chaos.factory,
  onTick: (sym, tick) => {
    if (sym !== symbol) return;
    chart.pushTick(tick);
    lastTickWall = Date.now();
    tickTimes.push(lastTickWall);
  },
  onStatus: (s: FeedClientStatus) => {
    const state = s.state === 'open' ? 'live' : s.state === 'reconnecting' ? 'reconnecting' : s.state === 'connecting' ? 'connecting' : s.state === 'stopped' ? 'offline' : 'idle';
    chart.setFeedStatus({ state, attempt: s.attempt, retryAt: s.retryAt });
    $('fState').textContent = s.state + (s.attempt ? ` (attempt ${s.attempt})` : '') + (s.error && s.state !== 'open' ? ` — ${s.error}` : '');
  },
  onReconnect: ({ downtimeMs }) => {
    chart.noteReconnect();
    toast(`Reconnected after ${(downtimeMs / 1000).toFixed(1)}s — backfilling the outage from REST`);
    const step = TIMEFRAME_MS[chart.getTimeframe()];
    void reconcile('reconnect', Date.now() - downtimeMs - 2 * step);
  },
});
feed.start();

// ------------------------------------------------------------------ reconciliation with the authoritative source
// Live candles are provisional: they are built from whatever ticks reached us. Twelve Data's REST bars are the
// official aggregate. Three moments pull them in: a detected gap, a reconnect, and a once-a-minute settlement pass.

const pendingHeals = new Set<string>();

async function reconcile(reason: 'gap' | 'reconnect' | 'settle', since: number | null, expect?: { from: number; to: number }, attempt = 0, timeframe: TimeframeId = chart.getTimeframe()): Promise<void> {
  const sym = symbol;
  const active = timeframe === chart.getTimeframe();
  const step = TIMEFRAME_MS[timeframe];
  try {
    const bars = since === null ? await fetchBars(sym, timeframe, 6) : await fetchBars(sym, timeframe, 500, Date.now() + step, since - step);
    if (sym !== symbol) return;
    // Settlement always corrects bars we have; it fills holes only when auto-heal is on (so a gap can be shown).
    const fillMissing = reason !== 'settle' || ($('autoHeal') as HTMLInputElement).checked;
    const r = chart.applyBackfill(bars, { timeframe, fillMissing });
    if (!active) {
      // background series (X-ray minutes): heal quietly
    } else if (reason === 'settle') {
      if (r.healed) toast(`Settlement healed ${r.healed} missing bar${r.healed === 1 ? '' : 's'}`);
    } else if (r.healed) {
      toast(`${reason === 'gap' ? 'Gap' : 'Outage'} healed: ${r.healed} bar${r.healed === 1 ? '' : 's'} restored from REST`);
    }
    if (expect) {
      // Twelve Data publishes a closed bar with a short lag: retry until every missing bucket is present.
      const have = new Set(bars.map((b) => b.time));
      let missing = 0;
      for (let t = expect.from; t < expect.to; t += step) if (!have.has(t)) missing++;
      if (missing > 0 && attempt < 5) {
        const delay = [4000, 10_000, 20_000, 40_000, 60_000][attempt];
        window.setTimeout(() => void reconcile(reason, since, expect, attempt + 1, timeframe), delay);
      } else if (missing > 0 && active) {
        toast(`${missing} bar${missing === 1 ? '' : 's'} still missing upstream: left as a visible gap, not invented`);
      }
    }
  } catch (err) {
    toast(`${reason} backfill failed: ${(err as Error).message}`);
  }
}

chart.on('gap', ({ timeframe, from, to, missing }) => {
  const visible = timeframe === chart.getTimeframe();
  const what = `${missing} × ${timeframe} bar${missing === 1 ? '' : 's'}`;
  if (!($('autoHeal') as HTMLInputElement).checked) {
    unhealed.push({ timeframe, from, to });
    if (visible) toast(`Feed gap: ${what} missing (auto-heal off: left visible)`);
    return;
  }
  const key = `${timeframe}|${from}`;
  if (pendingHeals.has(key)) return;
  pendingHeals.add(key);
  if (visible) toast(`Feed gap: ${what} missing — healing from REST…`);
  window.setTimeout(() => {
    pendingHeals.delete(key);
    void reconcile('gap', from, { from, to }, 0, timeframe);
  }, 1500);
});

// Gaps seen while auto-heal was off are healed as soon as it is switched back on.
const unhealed: Array<{ timeframe: TimeframeId; from: number; to: number }> = [];
$('autoHeal').addEventListener('change', () => {
  if (!($('autoHeal') as HTMLInputElement).checked) return;
  const list = unhealed.splice(0);
  if (list.length) toast(`Auto-heal on: healing ${list.length} open gap${list.length === 1 ? '' : 's'} from REST…`);
  for (const g of list) void reconcile('gap', g.from, { from: g.from, to: g.to }, 0, g.timeframe);
});

// Settlement pass, 20s after each minute closes (the provider needs a moment to publish the closed bar).
function scheduleSettle(): void {
  const delay = (80_000 - (Date.now() % 60_000)) % 60_000 || 60_000;
  window.setTimeout(() => {
    void reconcile('settle', null);
    // The hidden 1-minute series behind Bar X-ray settles too.
    if (chart.getTimeframe() !== '1m') void reconcile('settle', null, undefined, 0, '1m');
    scheduleSettle();
  }, delay);
}
scheduleSettle();

// ------------------------------------------------------------------ toolbar

const tfBox = $('tfs');
for (const id of TIMEFRAMES) {
  const b = document.createElement('button');
  b.textContent = id;
  b.dataset.tf = id;
  b.onclick = () => setTf(id);
  tfBox.appendChild(b);
}
function setTf(id: TimeframeId): void {
  chart.setTimeframe(id);
  tf = id;
  for (const b of tfBox.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tf === id);
  syncUrl();
}
setTf(tf);

const symSel = $('symbol') as HTMLSelectElement;
if (![...symSel.options].some((o) => o.value === symbol)) symSel.add(new Option(symbol, symbol));
symSel.value = symbol;
symSel.onchange = () => {
  symbol = symSel.value;
  tickTimes.length = 0;
  chart.setSymbol(symbol);
  feed.setSymbols([symbol]);
  syncUrl();
};

function syncUrl(): void {
  const q = new URLSearchParams({ symbol, tf });
  history.replaceState(null, '', `?${q}`);
}

let line = false;
$('type').onclick = () => {
  line = !line;
  chart.setOptions({ chartType: line ? 'line' : 'candles' });
  $('type').textContent = line ? 'Line' : 'Candles';
};
for (const [id, period] of [['ema20', 20], ['ema50', 50]] as const) {
  $(id).onclick = () => {
    if (indicators[id]) {
      chart.removeIndicator(indicators[id]);
      delete indicators[id];
    } else indicators[id] = chart.addIndicator('ema', period);
    $(id).classList.toggle('on', !!indicators[id]);
  };
}
let measureOn = false;
$('measure').onclick = () => {
  measureOn = !measureOn;
  chart.setMeasureMode(measureOn);
  $('measure').classList.toggle('on', measureOn);
  if (measureOn) toast('Measure: drag across bars (desktop: Shift+drag works any time)');
};
$('panelToggle').onclick = () => {
  const l = document.querySelector('.layout')!;
  l.classList.toggle('nopanel');
  $('panelToggle').setAttribute('aria-expanded', String(!l.classList.contains('nopanel')));
};
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement)?.tagName === 'SELECT') return;
  const n = Number(e.key);
  if (n >= 1 && n <= TIMEFRAMES.length) setTf(TIMEFRAMES[n - 1]);
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-chaos]')) {
  b.onclick = () => {
    switch (b.dataset.chaos) {
      case 'dup':
        chaos.controls.duplicateBurst(10);
        toast('Injected: every frame delivered twice + 3 replays');
        break;
      case 'ooo':
        chaos.controls.outOfOrder(5);
        toast('Injected: next 5 ticks held until this bar closes, then delivered late and reversed');
        break;
      case 'gap':
        chaos.controls.dropFor(150_000);
        toast('Injected: price frames dropped for 2½ minutes (heartbeats still pass)');
        break;
      case 'kill':
        chaos.controls.kill();
        toast('Injected: socket killed mid-stream');
        break;
    }
  };
}

// ------------------------------------------------------------------ HUD

function stat(label: string, value: string | number, hot = false): string {
  return `<div class="stat${hot ? ' hot' : ''}"><span>${label}</span><b>${value}</b></div>`;
}
window.setInterval(() => {
  const now = Date.now();
  while (tickTimes.length && now - tickTimes[0] > 60_000) tickTimes.shift();
  $('fRate').textContent = String(tickTimes.length);
  $('fLast').textContent = lastTickWall ? `${((now - lastTickWall) / 1000).toFixed(1)}s ago` : '—';
  const g = chart.getIntegrity();
  $('integrity').innerHTML =
    stat('Ticks received', g.ticks) + stat('Applied', g.applied) +
    stat('Duplicates dropped', g.duplicates, g.duplicates > 0) + stat('Out-of-order', g.outOfOrder, g.outOfOrder > 0) +
    stat('Late merged', g.lateMerged, g.lateMerged > 0) + stat('Gap bars inserted', g.gapFills, g.gapFills > 0) +
    stat('Gaps detected', g.gapsDetected, g.gapsDetected > 0) + stat('Bars healed', g.backfilledBars, g.backfilledBars > 0) +
    stat('Bars settled', g.settledBars) + stat('Live bars corrected', g.correctedBars, g.correctedBars > 0) +
    stat('Reconnects', g.reconnects, g.reconnects > 0) + stat('Bars repaired', g.repairedBars, g.repairedBars > 0);
  const p = chart.getStats();
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  $('perf').innerHTML =
    stat('Frame time', `${p.avgFrameMs.toFixed(2)} ms`) + stat('Tick → paint', `${p.tickToPaintMs.toFixed(1)} ms`) +
    stat('Visible bars', p.visibleBars) + stat('Bars in memory', p.totalBars) +
    stat('Frames drawn', p.frames) + stat('JS heap', mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB` : 'n/a');
  const c = chaos.controls.stats;
  $('cStats').textContent = `dup ${c.duplicated} · late ${c.delayed} · dropped ${c.dropped} · kills ${c.kills}`;
}, 500);

let toastTimer = 0;
function toast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 3200);
}

// Debug handle for automated checks only (?debug=1). Off by default: no chart, feed or data object is reachable from window.
if (params.get('debug') === '1') (window as unknown as Record<string, unknown>).tickframe = { chart, feed, chaos: chaos.controls };
