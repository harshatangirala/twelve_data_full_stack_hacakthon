// Demo app: wires the library to our server (history over REST, live ticks over WebSocket).
// This file is the "host". The chart itself knows nothing about Twelve Data, sockets or this DOM.
import { createChart, FeedClient, withChaos, TIMEFRAMES, TIMEFRAME_MS, type Bar, type TimeframeId, type FeedClientStatus } from '../src/index.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

let symbol = params.get('symbol') ?? 'BTC/USD';
let tf = (params.get('tf') as TimeframeId) ?? '1m';
if (!TIMEFRAMES.includes(tf)) tf = '1m';

// Crypto trades around the clock: every absent minute is a gap. FX and stocks have closures that are not gaps.
const isContinuous = (sym: string): boolean => /^(BTC|ETH|SOL|XRP|DOGE|ADA|LTC)\//.test(sym);
const chart = createChart($('chart'), { symbol, timeframe: tf, sourceLabel: 'Twelve Data · live', historyChunk: 600, continuous: isContinuous(symbol) });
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

// One-minute bars behind Bar X-ray. A failed or rate-limited fetch is retried (3s, 10s, 30s), never dropped silently.
async function loadMinutes(sym: string, attempt = 0): Promise<void> {
  try {
    const b = await fetchBars(sym, '1m', 5000);
    if (sym === symbol) chart.setHistory(b, { timeframe: '1m' });
  } catch (err) {
    if (sym !== symbol) return;
    if (attempt < 3) window.setTimeout(() => void loadMinutes(sym, attempt + 1), [3000, 10_000, 30_000][attempt]);
    else toast(`Minute bars for Bar X-ray unavailable: ${(err as Error).message}`);
  }
}

chart.on('requestHistory', async ({ symbol: sym, timeframe, before, count }) => {
  try {
    const bars = await fetchBars(sym, timeframe, count, before);
    if (sym !== symbol) return;
    if (before === null) {
      chart.setHistory(bars, { timeframe });
      // Bar X-ray on higher timeframes reads the 1-minute path inside each bar.
      if (timeframe !== '1m') void loadMinutes(sym);
    } else {
      const added = chart.prependHistory(bars, { timeframe, exhausted: bars.length === 0 });
      if (added) toast(`Loaded ${added} older ${timeframe} bars`, false);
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
    // A rejected subscription on an open socket is shown on the chart badge, not hidden behind "LIVE".
    const rejected = s.state === 'open' && s.error?.startsWith('rejected') ? s.error : undefined;
    chart.setFeedStatus({ state, attempt: s.attempt, retryAt: s.retryAt, message: rejected });
    $('fState').textContent = (s.state === 'open' ? 'connected' : s.state) + (s.attempt ? ` (attempt ${s.attempt})` : '') + (s.error ? ` — ${s.error}` : '');
  },
  onReconnect: ({ downtimeMs }) => {
    chart.noteReconnect();
    const step = TIMEFRAME_MS[chart.getTimeframe()];
    const since = Date.now() - downtimeMs - 2 * step;
    if (!autoHeal()) {
      unhealed.push({ sym: symbol, timeframe: chart.getTimeframe(), from: since, to: Date.now() });
      toast(`Reconnected after ${(downtimeMs / 1000).toFixed(1)}s (auto-heal off: outage left visible)`);
      return;
    }
    toast(`Reconnected after ${(downtimeMs / 1000).toFixed(1)}s — backfilling the outage from REST`);
    void reconcile(symbol, 'reconnect', since);
  },
});
feed.start();

// ------------------------------------------------------------------ reconciliation with the authoritative source
// Live candles are provisional: they are built from whatever ticks reached us. Twelve Data's REST bars are the
// official aggregate. Three moments pull them in: a detected gap, a reconnect, and a once-a-minute settlement pass.

const autoHeal = (): boolean => ($('autoHeal') as HTMLInputElement).checked;
const pendingHeals = new Set<string>();
// Gaps seen while auto-heal was off, healed as soon as it is switched back on (only for the symbol they belong to).
const unhealed: Array<{ sym: string; timeframe: TimeframeId; from: number; to: number }> = [];

/**
 * Pull authoritative bars and merge them. Every job is bound to the symbol it was created for: a retry that fires
 * after a symbol switch is dropped instead of writing one instrument's bars into another.
 * Auto-heal is checked when the answer arrives, so unticking it stops holes from being filled on every path
 * (gap repair, reconnect backfill and settlement alike); existing bars are still settled.
 */
async function reconcile(sym: string, reason: 'gap' | 'reconnect' | 'settle', since: number | null, expect?: { from: number; to: number }, attempt = 0, timeframe: TimeframeId = chart.getTimeframe()): Promise<void> {
  if (sym !== symbol) return;
  const active = timeframe === chart.getTimeframe();
  const step = TIMEFRAME_MS[timeframe];
  try {
    const bars = since === null ? await fetchBars(sym, timeframe, 6) : await fetchBars(sym, timeframe, 500, Date.now() + step, since - step);
    if (sym !== symbol) return;
    const fillMissing = autoHeal();
    const r = chart.applyBackfill(bars, { timeframe, fillMissing });
    if (!active) {
      // background series (X-ray minutes): heal quietly
    } else if (reason === 'settle') {
      if (r.healed) toast(`Settlement restored ${r.healed} missing bar${r.healed === 1 ? '' : 's'}`);
      if (r.corrected) note(`Settlement: ${r.corrected} live candle${r.corrected === 1 ? '' : 's'} differed from the official bar → corrected (amber dot, hover for before → after)`);
    } else if (r.healed) {
      toast(`${reason === 'gap' ? 'Gap' : 'Outage'} healed: ${r.healed} bar${r.healed === 1 ? '' : 's'} restored from REST`);
    }
    if (!expect) return;
    if (!fillMissing) {
      unhealed.push({ sym, timeframe, from: expect.from, to: expect.to });
      return;
    }
    // Twelve Data publishes a closed bar with a short lag: retry while a bucket is still absent from the CHART
    // (another path, such as settlement, may already have restored it).
    const have = new Set(chart.getBars(expect.from, expect.to, { timeframe }).map((b) => b.time));
    let missing = 0;
    for (let t = expect.from; t < expect.to; t += step) if (!have.has(t)) missing++;
    if (missing > 0 && attempt < 5) {
      const delay = [4000, 10_000, 20_000, 40_000, 60_000][attempt];
      window.setTimeout(() => void reconcile(sym, reason, since, expect, attempt + 1, timeframe), delay);
    } else if (missing > 0 && active) {
      toast(`${missing} bar${missing === 1 ? '' : 's'} still missing upstream: left as a visible gap, not invented`);
    }
  } catch (err) {
    if (active) toast(`${reason} backfill failed: ${(err as Error).message}`);
  }
}

chart.on('gap', ({ symbol: sym, timeframe, from, to, missing }) => {
  const visible = timeframe === chart.getTimeframe();
  const what = `${missing} × ${timeframe} bar${missing === 1 ? '' : 's'}`;
  if (!autoHeal()) {
    unhealed.push({ sym, timeframe, from, to });
    if (visible) toast(`Feed gap: ${what} missing (auto-heal off: left visible)`);
    return;
  }
  const key = `${sym}|${timeframe}|${from}`;
  if (pendingHeals.has(key)) return;
  pendingHeals.add(key);
  if (visible) toast(`Feed gap: ${what} missing — healing from REST…`);
  window.setTimeout(() => {
    pendingHeals.delete(key);
    void reconcile(sym, 'gap', from, { from, to }, 0, timeframe);
  }, 1500);
});

$('autoHeal').addEventListener('change', () => {
  if (!autoHeal()) return;
  const list = unhealed.splice(0).filter((g) => g.sym === symbol);
  if (list.length) toast(`Auto-heal on: healing ${list.length} open gap${list.length === 1 ? '' : 's'} from REST…`);
  for (const g of list) void reconcile(g.sym, 'gap', g.from, { from: g.from, to: g.to }, 0, g.timeframe);
});

// Settlement pass, 20s after each minute closes (the provider needs a moment to publish the closed bar).
function scheduleSettle(): void {
  const delay = (80_000 - (Date.now() % 60_000)) % 60_000 || 60_000;
  window.setTimeout(() => {
    void reconcile(symbol, 'settle', null);
    // The hidden 1-minute series behind Bar X-ray settles too.
    if (chart.getTimeframe() !== '1m') void reconcile(symbol, 'settle', null, undefined, 0, '1m');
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
  unhealed.length = 0;
  pendingHeals.clear();
  note(`Switched to ${symbol}: new instrument, fresh counters`);
  chart.setOptions({ continuous: isContinuous(symbol) });
  chart.setSymbol(symbol);
  feed.setSymbols([symbol]);
  syncUrl();
};

function syncUrl(): void {
  const q = new URLSearchParams({ symbol, tf });
  history.replaceState(null, '', `?${q}`);
}

const TYPES = [['candles', 'Candles'], ['hollow', 'Hollow'], ['line', 'Line']] as const;
let typeIdx = 0;
$('type').onclick = () => {
  typeIdx = (typeIdx + 1) % TYPES.length;
  chart.setOptions({ chartType: TYPES[typeIdx][0] });
  $('type').textContent = TYPES[typeIdx][1];
};

// Clock and time zone: bar times are easy to check against the provider (UTC) or your own clock.
let tzMode: 'local' | 'UTC' = 'local';
const offset = (): string => {
  const m = -new Date().getTimezoneOffset();
  if (!m) return 'UTC';
  const sign = m > 0 ? '+' : '-';
  const a = Math.abs(m);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
};
function drawClock(): void {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const [h, mi, se] = tzMode === 'UTC' ? [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()] : [d.getHours(), d.getMinutes(), d.getSeconds()];
  $('clock').textContent = `${p(h)}:${p(mi)}:${p(se)} ${tzMode === 'UTC' ? 'UTC' : offset()}`;
}
$('clock').onclick = () => {
  tzMode = tzMode === 'local' ? 'UTC' : 'local';
  chart.setOptions({ timeZone: tzMode });
  drawClock();
  toast(`Chart times now in ${tzMode === 'UTC' ? 'UTC (the provider\'s clock)' : `local time (${offset()})`}`, false);
};
drawClock();

// For agents: the chart describes itself as JSON. A human can paste it into any assistant; a test can assert on it.
$('ai').onclick = async () => {
  const d = chart.describe();
  const text = `Tickframe chart view (from chart.describe(); times in UTC):\n${JSON.stringify(d, null, 2)}`;
  try {
    await navigator.clipboard.writeText(text);
    $('ai').classList.add('done');
    $('ai').textContent = 'Copied ✓';
    window.setTimeout(() => {
      $('ai').classList.remove('done');
      $('ai').textContent = 'Copy view for AI';
    }, 1600);
  } catch {
    toast('Clipboard blocked by the browser: chart.describe() returns the same JSON', false);
  }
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
$('measure').onclick = () => chart.setMeasureMode(!measureOn);
// One source of truth: the button follows the chart's mode, whether it changed by click, M key or API.
chart.on('mode', ({ measure }) => {
  measureOn = measure;
  $('measure').classList.toggle('on', measure);
  if (measure) toast('Measure: drag across bars (desktop: Shift+drag works any time)', false);
});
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
let lastFrames = 0;
let lastFramesAt = Date.now();
window.setInterval(() => {
  const now = Date.now();
  drawClock();
  while (tickTimes.length && now - tickTimes[0] > 60_000) tickTimes.shift();
  $('fRate').textContent = String(tickTimes.length);
  $('fLast').textContent = lastTickWall ? `${((now - lastTickWall) / 1000).toFixed(1)}s ago` : '—';
  const g = chart.getIntegrity();
  $('integrity').innerHTML =
    stat('Prices received', g.ticks) + stat('Applied to bars', g.applied) +
    stat('Duplicates dropped', g.duplicates, g.duplicates > 0) + stat('Out-of-order merged', `${g.lateMerged} / ${g.outOfOrder}`, g.outOfOrder > 0) +
    stat('Gaps detected', g.gapsDetected, g.gapsDetected > 0) + stat('Gaps on screen', g.gapsVisible, g.gapsVisible > 0) +
    stat('Bars healed', g.backfilledBars, g.backfilledBars > 0) + stat('Bars settled', g.settledBars) +
    stat('Live bars corrected', g.correctedBars, g.correctedBars > 0) + stat('Reconnects', g.reconnects, g.reconnects > 0);
  const p = chart.getStats();
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const fps = ((p.frames - lastFrames) * 1000) / Math.max(1, now - lastFramesAt);
  lastFrames = p.frames;
  lastFramesAt = now;
  $('perf').innerHTML =
    stat('Frame build + draw', `${p.avgFrameMs.toFixed(2)} ms`) + stat('Price → painted', `${p.tickToPaintMs.toFixed(1)} ms`) +
    stat('Bars drawn / loaded', `${p.visibleBars} / ${p.totalBars}`) + stat('Redraws / s', fps.toFixed(1)) +
    stat('JS heap', mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB` : 'n/a') + stat('Library', '≈25 KB gzip');
  const c = chaos.controls.stats;
  $('cStats').textContent = `dup ${c.duplicated} · late ${c.delayed} · dropped ${c.dropped} · kills ${c.kills}`;
}, 500);

let toastTimer = 0;
/** Add a line to the Activity card without a pop-up. */
function note(msg: string): void {
  toast(msg, true, false);
}

/** Show a message; incidents and repairs (log = true) also go to the Activity card with their time. */
function toast(msg: string, log = true, popup = true): void {
  if (log) {
    const ol = $('log');
    ol.querySelector('.empty')?.remove();
    const li = document.createElement('li');
    const t = document.createElement('time');
    t.textContent = new Date().toLocaleTimeString([], { hour12: false });
    li.append(t, msg);
    ol.prepend(li);
    while (ol.children.length > 30) ol.lastElementChild?.remove();
  }
  if (!popup) return;
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 3200);
}

// Debug handle for automated checks only (?debug=1). Off by default: no chart, feed or data object is reachable from window.
if (params.get('debug') === '1') (window as unknown as Record<string, unknown>).tickframe = { chart, feed, chaos: chaos.controls };
