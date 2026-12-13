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
const chart = createChart($('chart'), { symbol, timeframe: tf, sourceLabel: 'Twelve Data · live', historyChunk: 600, continuous: isContinuous(symbol), xray: false });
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

// Bumped on every instrument change. Work started for an older one is dropped, even after switching back.
let gen = 0;
const closedBefore = (timeframe: TimeframeId): number => Math.floor(Date.now() / TIMEFRAME_MS[timeframe]) * TIMEFRAME_MS[timeframe];

// One-minute bars behind Bar X-ray. A failed or rate-limited fetch is retried (3s, 10s, 30s), never dropped silently.
async function loadMinutes(sym: string, attempt = 0, g = gen): Promise<void> {
  try {
    const b = await fetchBars(sym, '1m', 5000);
    if (g !== gen) return;
    const held = chart.getBars(-Infinity, Infinity, { timeframe: '1m' });
    if (!held.length) chart.setHistory(b, { timeframe: '1m' });
    else {
      // Merge into what is already there: replacing it would move a panned 1m view and drop repaired minutes.
      if (b.length && b[0].time < held[0].time) chart.prependHistory(b, { timeframe: '1m' });
      chart.applyBackfill(b.filter((x) => x.time < closedBefore('1m')), { timeframe: '1m', fillMissing: autoHeal() });
    }
  } catch (err) {
    if (g !== gen) return;
    if (attempt < 3) window.setTimeout(() => void loadMinutes(sym, attempt + 1, g), [3000, 10_000, 30_000][attempt]);
    else toast(`Minute bars for Bar X-ray unavailable: ${(err as Error).message}`);
  }
}

chart.on('requestHistory', async ({ symbol: sym, timeframe, before, count }) => {
  const g = gen;
  try {
    const bars = await fetchBars(sym, timeframe, count, before);
    if (g !== gen) return;
    if (before === null) {
      chart.setHistory(bars, { timeframe });
      // Bar X-ray on higher timeframes reads the 1-minute path inside each bar.
      if (timeframe !== '1m') void loadMinutes(sym);
    } else {
      const added = chart.prependHistory(bars, { timeframe, exhausted: bars.length === 0 });
      if (added) toast(`Loaded ${added} older ${timeframe} bars`, false);
    }
  } catch (err) {
    if (g !== gen) return;
    chart.historyFailed(before, { timeframe });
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
    const lost = Math.min(Date.now() - downtimeMs, awaySince || Infinity);
    awaySince = 0;
    recover(lost, `Reconnected after ${((Date.now() - lost) / 1000).toFixed(1)}s`);
  },
});
feed.start();

// ------------------------------------------------------------------ recovery: reconnects and waking phones

/** Fetch the closed bars we may have missed since `lostAt` (bucket-aligned, so nothing half-formed counts as healed). */
function recover(lostAt: number, what: string): void {
  const timeframe = chart.getTimeframe();
  const step = TIMEFRAME_MS[timeframe];
  const from = Math.floor(lostAt / step) * step - step;
  const to = closedBefore(timeframe);
  if (!autoHeal()) {
    if (to > from) unhealed.push({ sym: symbol, timeframe, from, to });
    toast(`${what} (auto-heal off: outage left visible)`);
    return;
  }
  toast(`${what}: checking the bars against REST`);
  void reconcile(symbol, 'reconnect', from);
}

// A phone that sleeps or switches apps freezes timers and sockets. On return: reconnect if silent, then backfill.
let hiddenAt = 0;
let awaySince = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    return;
  }
  const since = hiddenAt;
  hiddenAt = 0;
  if (!since || Date.now() - since < 5000) return;
  if (Date.now() - lastTickWall > 5000) {
    awaySince = since;
    feed.reconnectNow();
  } else recover(since, `Back after ${Math.round((Date.now() - since) / 1000)}s`);
});

// ------------------------------------------------------------------ refresh: reload the bars, reset the view

let refreshing = false;
async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  $('refresh').classList.add('busy');
  const sym = symbol;
  const timeframe = chart.getTimeframe();
  const g = gen;
  chart.resetView();
  if (Date.now() - lastTickWall > 5000) feed.reconnectNow();
  try {
    const bars = await fetchBars(sym, timeframe, 600);
    if (g !== gen) return;
    chart.setHistory(bars, { timeframe });
    chart.resetView();
    if (timeframe !== '1m') void loadMinutes(sym);
    toast(`Refreshed: latest ${bars.length} × ${timeframe} bars, view reset`);
  } catch (err) {
    toast(`Refresh failed (view was reset): ${(err as Error).message}`);
  } finally {
    // A short cool-down protects the shared API quota from repeated taps.
    window.setTimeout(() => {
      refreshing = false;
      $('refresh').classList.remove('busy');
    }, 1500);
  }
}
$('refresh').onclick = () => void refresh();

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
async function reconcile(sym: string, reason: 'gap' | 'reconnect' | 'settle', since: number | null, expect?: { from: number; to: number }, attempt = 0, timeframe: TimeframeId = chart.getTimeframe(), g = gen): Promise<void> {
  if (g !== gen || sym !== symbol) return;
  const active = timeframe === chart.getTimeframe();
  const step = TIMEFRAME_MS[timeframe];
  try {
    const bars = since === null ? await fetchBars(sym, timeframe, 6) : await fetchBars(sym, timeframe, 500, Date.now() + step, since - step);
    if (g !== gen) return;
    const fillMissing = autoHeal();
    // Outside settlement only closed bars go in: the forming one is being built from live prices, not "healed".
    const usable = reason === 'settle' ? bars : bars.filter((b) => b.time < closedBefore(timeframe));
    const r = chart.applyBackfill(usable, { timeframe, fillMissing });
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
      window.setTimeout(() => void reconcile(sym, reason, since, expect, attempt + 1, timeframe, g), delay);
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
  const g = gen;
  window.setTimeout(() => {
    pendingHeals.delete(key);
    void reconcile(sym, 'gap', from, { from, to }, 0, timeframe, g);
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
  gen++;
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
  const tab = document.body.dataset.tab;
  if (tab && tab !== 'chart') q.set('tab', tab);
  history.replaceState(null, '', `?${q}`);
}

const TYPES = [['candles', 'Candles'], ['hollow', 'Hollow'], ['line', 'Line']] as const;
let typeIdx = 0;
$('type').onclick = () => {
  typeIdx = (typeIdx + 1) % TYPES.length;
  chart.setOptions({ chartType: TYPES[typeIdx][0] });
  $('type').querySelector('em')!.textContent = TYPES[typeIdx][1];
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
async function copyView(): Promise<void> {
  try {
    const text = `Tickframe chart view (from chart.describe(); times in UTC):\n${JSON.stringify(chart.describe(), null, 2)}`;
    await navigator.clipboard.writeText(text);
    toast('Copied the chart view as JSON', false);
  } catch {
    toast('Clipboard blocked by the browser: the same JSON is in the Agent view', false);
  }
}
$('ai').onclick = () => void copyView();
$('ai2').onclick = () => void copyView();
function renderAgent(): void {
  $('agentJson').textContent = document.body.dataset.tab === 'agent' ? JSON.stringify(chart.describe(), null, 2) : '';
}
for (const [id, period] of [['ema20', 20], ['ema50', 50]] as const) {
  $(id).onclick = () => {
    if (indicators[id]) {
      chart.removeIndicator(indicators[id]);
      delete indicators[id];
    } else indicators[id] = chart.addIndicator('ema', period);
    $(id).classList.toggle('on', !!indicators[id]);
    $(id).setAttribute('aria-pressed', String(!!indicators[id]));
  };
}

// ------------------------------------------------------------------ tools: one at a time, off until chosen

type Tool = 'none' | 'measure' | 'xray';
let tool: Tool = 'none';
let tried = false; // the hint leaves for good once a try-it box has been used
function setTool(next: Tool): void {
  tool = next;
  chart.clearSelection(); // whatever the last tool left on screen goes first: two cards never stack
  chart.setOptions({ xray: next === 'xray' ? 'click' : false });
  chart.setMeasureMode(next === 'measure');
  // If the minute history never arrived (slow or failed request), ask again now that it is needed.
  if (next === 'xray' && chart.getTimeframe() !== '1m' && chart.getBars(-Infinity, Infinity, { timeframe: '1m' }).length < 100) void loadMinutes(symbol);
  for (const id of ['measure', 'xray'] as const) {
    $(id).classList.toggle('on', next === id);
    $(id).setAttribute('aria-pressed', String(next === id));
  }
  const touch = window.matchMedia('(pointer: coarse)').matches;
  $('toolChip').hidden = next === 'none';
  $('tryHint').hidden = tried || next !== 'none';
  drawMeasure(null);
  $('toolText').textContent = next === 'measure' ? 'Measure: drag point to point (snaps to O H L C)' : next === 'xray' ? `Look inside: ${touch ? 'tap' : 'click'} a candle` : '';
}
function setMenu(open: boolean): void {
  $('menu').hidden = !open;
  $('menuBtn').setAttribute('aria-expanded', String(open));
}
$('menuBtn').onclick = () => setMenu($('menu').hidden === true);
document.addEventListener('pointerdown', (e) => {
  const t = e.target as Node;
  if (!$('menu').hidden && !$('menu').contains(t) && !$('menuBtn').contains(t)) setMenu(false);
}, true);
for (const id of ['measure', 'xray'] as const) {
  $(id).onclick = () => {
    setTool(tool === id ? 'none' : id);
    setMenu(false);
    if (tool !== 'none') setTab('chart');
  };
}
$('toolOff').onclick = () => setTool('none');
// The M key and Shift+drag change the chart's mode directly; the menu and the chip follow it.
chart.on('mode', ({ measure }) => {
  if (measure && tool !== 'measure') setTool('measure');
  else if (!measure && tool === 'measure') setTool('none');
});

// Phones held upright: the figures get their own space under the chart, so nothing covers the candles. The space is
// reserved as soon as Measure is on, so the chart never resizes under a dragging finger.
const phone = window.matchMedia('(max-width: 860px) and (min-height: 501px)');
function drawMeasure(st: ReturnType<typeof chart.getRangeStats>): void {
  const el = $('measurePanel');
  el.hidden = !(phone.matches && tool === 'measure' && document.body.dataset.tab === 'chart');
  if (el.hidden) return;
  if (!st) {
    el.innerHTML = '<p>Drag from one candle to another. Results appear here.</p>';
    return;
  }
  const pct = (x: number) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(2)}%`;
  const num = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 5 });
  const cell = (k: string, v: string) => `<div><span>${k}</span><b>${v}</b></div>`;
  el.innerHTML =
    `<h4 class="${st.change >= 0 ? 'up' : 'down'}">${st.change >= 0 ? '▲' : '▼'} ${pct(st.changePct)} <small>${st.change >= 0 ? '+' : ''}${num(Number(st.change.toFixed(5)))} · ${st.bars} bars</small></h4>` +
    cell('From', num(st.open)) + cell('To', num(st.close)) + cell('Efficiency', st.efficiency.toFixed(2)) +
    cell('High', num(st.high)) + cell('Low', num(st.low)) + cell('Up / down', `${st.upBars} / ${st.downBars}`) +
    cell('Drawdown ≥', pct(st.maxDrawdownPct)) + cell('Run-up ≥', pct(st.maxRunUpPct)) + cell('Volatility', Number.isFinite(st.realizedVolPct) ? `${(st.realizedVolPct * 100).toFixed(1)}%` : 'n/a');
}
chart.on('measure', (st) => drawMeasure(st));
const syncMeasureCard = (): void => chart.setOptions({ measureCard: !phone.matches });
phone.addEventListener('change', () => { syncMeasureCard(); drawMeasure(null); });
syncMeasureCard();
// A new timeframe or symbol drops the measurement, so the old figures go too.
tfBox.addEventListener('click', () => drawMeasure(null));
symSel.addEventListener('change', () => drawMeasure(null));

// ------------------------------------------------------------------ sections: tabs on desktop, bottom bar on phones

const TABS = ['chart', 'guide', 'live', 'lab', 'agent'] as const;
type Tab = (typeof TABS)[number];
const narrow = window.matchMedia('(max-width: 860px), (max-width: 960px) and (max-height: 500px)');
function setTab(tab: Tab): void {
  document.body.dataset.tab = tab;
  // Desktop always shows a section beside the chart, so "chart" there means the guide.
  const view: Tab = tab === 'chart' ? 'guide' : tab;
  const selected: Tab = tab === 'chart' && !narrow.matches ? 'guide' : tab;
  for (const b of document.querySelectorAll<HTMLButtonElement>('button[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === selected));
  for (const v of document.querySelectorAll<HTMLElement>('[data-view]')) v.hidden = v.dataset.view !== view;
  renderAgent();
  drawMeasure(null);
  syncUrl();
}
for (const b of document.querySelectorAll<HTMLButtonElement>('button[data-tab]')) b.onclick = () => setTab(b.dataset.tab as Tab);
narrow.addEventListener('change', () => setTab(document.body.dataset.tab as Tab));
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-go]')) {
  b.onclick = () => {
    const go = b.dataset.go;
    tried = true;
    $('tryHint').hidden = true;
    if (go === 'lab' || go === 'agent') {
      setTool('none');
      return setTab(go);
    }
    setTab('chart');
    if (go === 'xray') setTf('5m');
    setTool(go === 'xray' ? 'xray' : 'measure');
  };
}
$('tryHint').onclick = () => {
  document.querySelector('.layout')!.classList.remove('nopanel');
  setTab('guide');
  const card = $('tryCard');
  card.scrollIntoView({ block: 'nearest' });
  card.classList.remove('flash');
  void card.offsetWidth; // restart the highlight if it was already running
  card.classList.add('flash');
};
const startTab = params.get('tab') as Tab | null;
setTab(startTab && TABS.includes(startTab) ? startTab : 'chart');
$('panelToggle').onclick = () => {
  const l = document.querySelector('.layout')!;
  l.classList.toggle('nopanel');
  $('panelToggle').setAttribute('aria-expanded', String(!l.classList.contains('nopanel')));
};
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement)?.tagName === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'r' || e.key === 'R') void refresh();
  if (e.key === 'Escape') setMenu(false);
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
let beat = 0;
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
    stat('Duplicates dropped', g.duplicates, g.duplicates > 0) + stat('Late prices', g.outOfOrder, g.outOfOrder > 0) +
    stat('Late bar updates', g.lateMerged, g.lateMerged > 0) +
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
    stat('JS heap', mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB` : 'n/a') + stat('Library', '≈27 KB gzip');
  if (++beat % 4 === 0 && document.body.dataset.tab === 'agent') renderAgent();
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
