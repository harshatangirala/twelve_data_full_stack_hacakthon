# Tickframe

## Live links

**1. Main link (Render, permanent address): [https://twelve-data-full-stack-hacakthon.onrender.com/?symbol=BTC%2FUSD&tf=1m](https://twelve-data-full-stack-hacakthon.onrender.com/?symbol=BTC%2FUSD&tf=1m)**

[Lifecycle harness](https://twelve-data-full-stack-hacakthon.onrender.com/harness.html?n=60) · [Script-tag embed](https://twelve-data-full-stack-hacakthon.onrender.com/embed.html)

**2. Backup link (Cloudflare tunnel): [https://swaziland-mines-matthew-residence.trycloudflare.com/?symbol=BTC%2FUSD&tf=1m](https://swaziland-mines-matthew-residence.trycloudflare.com/?symbol=BTC%2FUSD&tf=1m)**

[Lifecycle harness](https://swaziland-mines-matthew-residence.trycloudflare.com/harness.html?n=60) · [Script-tag embed](https://swaziland-mines-matthew-residence.trycloudflare.com/embed.html)

The backup runs from the author's laptop. It works only while that laptop is on and online, and its address changes if the tunnel restarts.

> [!IMPORTANT]
> **Judges, please note: the first visit to the main link can take up to about a minute to load. Render's free plan puts the app to sleep after about 15 minutes without visitors. This delay comes from the free hosting, not from the Tickframe chart engine. Please wait, or refresh once.**
>
> **Visitor limit: on the Render link, many people using it at the same time may share one request limit and see "too many requests". This comes from running behind the host's proxy. Wait a minute and retry, or use the backup link.**

Both links need the hackathon Twelve Data key, which may be switched off after the event.

A real-time financial charting engine written from scratch in TypeScript: no charting library, no framework, zero runtime dependencies. It streams live Twelve Data prices, and it stays correct when the feed misbehaves.

**New here?** Read the [project guide (PDF)](docs/Tickframe_Project_Guide.pdf): the task, what was built, how each feature works.

**Notes from the build:** [study and demo guide (PDF)](docs/Tickframe_Study_Guide.pdf) · [demo script](docs/DEMO.md) · [design decisions](docs/DECISIONS.md) · [requirements checklist](docs/CHECKLIST.md) · [research](docs/RESEARCH.md) · [porting](docs/PORTING.md) · [independent reviews](docs/reviews/)

<sub>The main link runs `server/server.ts` on Render. The backup runs the same server on the author's machine through a Cloudflare quick tunnel (`RUN_PUBLIC.cmd`).</sub>

![Tickframe: live BTC/USD 5m; Bar X-ray with its five-minute evidence strip, low first then high](docs/img/tickframe.jpg)

| | |
|---|---|
| Library size | **27.0 KB** gzip, minified (full browser library), **19.7 KB** gzip (portable core only) |
| Runtime dependencies | **0** in the library (the demo server uses `ws`). Type declarations included (`dist/types`), checked from a consumer project under `bundler` and `node16` resolution |
| Tests | **77** (`npm test`), including a 300-shuffle order-independence property test and regression tests for issues found by two independent reviews (`test/review*.test.ts`) |
| Lifecycle | `harness.html?n=60`: 60 mount → feed → drag → zoom → resize → switch timeframe → `destroy()` cycles, every other one destroyed in the middle of a touch long-press. **0** tracked listeners, intervals, timeouts, animation frames or observers left, and the host element is empty right after `destroy()`. Heap is shown but not asserted (garbage collection is the browser's call). |
| Frame cost | Headless CPU time to ingest one tick and build both layers' draw commands (canvas painting is not included): **0.6 ms** with 50k bars loaded (165 drawn), **1.9 ms** with 150k loaded and fully zoomed out (about 3,000 in view, aggregated per pixel column). `node bench/frame.bench.ts`, Node 24. |

---

## Why this exists

Most charting libraries assume a clean feed. Real feeds are not clean. In a sample we took during the build, 89 of 168 Twelve Data stream frames repeated an earlier frame exactly (same stamp, same price), and every crypto frame inside a minute carried **the same timestamp**. The REST API also publishes a closed bar about a minute late. A chart that trusts the feed either draws wrong candles or silently papers over holes.

Tickframe treats feed integrity as a feature:

1. **Explicit update rules** for duplicates, out-of-order ticks, late inserts, stale ticks, ties and authoritative history (below). They are tested, not implied.
2. **Never invent data.** A missing interval is drawn as a visible seam ("2 missing"), never as a flat bar, and is healed from REST when the provider publishes it.
3. **Settlement.** Live candles are provisional. Once a minute, recent closed bars are replaced by Twelve Data's official aggregate. The chart counts how often the live candle was wrong, marks those bars with a small amber dot, and on hover shows what the live candle said versus the official bar.

## Two workflows that are missing or awkward in TradingView

We checked TradingView's documentation for each claim (sources in [docs/RESEARCH.md](docs/RESEARCH.md)). The point is the interaction saved, not that the underlying data is unobtainable elsewhere.

| Workflow | What Tickframe does | What it takes in TradingView |
|---|---|---|
| **"Can I trust this candle?"** Feed integrity with provenance | A live status badge (LIVE, quiet Ns, reconnecting in Ns, rejected), gap seams with their exact times, a mark on every bar restored from REST, an amber dot on every live candle the official bar corrected (hover: `SETTLED H 87,001→87,010`), counters for duplicates, out-of-order, heals and corrections, and an Activity log. | We found no documented way to see which bars were missing, restored or corrected. |
| **"What did this move cost to hold?"** Instant Measure | Drag from point to point (ends snap to open, high, low or close and can be moved): % change, the drawdown and run-up the bars *prove* (a lower bound, see rules), realized volatility, trend efficiency (Kaufman ER), up/down bars. | The Date & Price Range tools report change, %, bars, time and volume, and volatility exists as a separate indicator. We found no single selection that also gives drawdown and trend efficiency. |

A third, smaller one: **Bar X-ray**. In the demo, choose Look inside a candle, then click or tap a candle on 5m or higher to see the path inside it from the provider's one-minute bars, and which extreme came first, stated only when the minute bars prove it (every minute present and official, the high and the low in different minutes). Otherwise the card says "order unknown" and why. An evidence strip under the graph shows every expected minute as official, provisional or missing, and marks H and L only when the order is proven; `describe()` returns the same cells. On 1m it shows the prices received live, labelled as a sample. TradingView exposes lower-timeframe data to Pine scripts (`request.security_lower_tf`) and to its strategy tester (Bar Magnifier); pointing at a candle does not show it. The card opens only on a click or tap (`xray: 'click'`), so it never follows the pointer around; `xray: true`, the library default, shows it on hover.

**For agents as well as people.** `chart.describe()` returns what is on screen as plain JSON: the visible window's change, range and proven drawdown, the selection, the hovered bar with its X-ray verdict, indicator values, integrity counters, the feed state and plain-language caveats. An AI assistant or a test reads the chart without scraping pixels, and never receives the raw series. The demo's **Copy view for AI** button puts it on the clipboard. Coding agents start at [AGENTS.md](AGENTS.md).

The demo's **Chaos lab** breaks the feed on purpose (duplicate bursts, out-of-order delivery, a 2½-minute drop, a killed socket) underneath the client, so the engine sees real disorder.

## Quick start

```bash
npm install
cp .env.example .env        # put TWELVEDATA_API_KEY=... in it; the key never reaches the browser
npm run build               # dist/ (library) and site/ (demo)
node server/server.ts       # http://localhost:8787
npm test                    # 77 tests
npm run typecheck           # also proves src/core compiles with NO DOM types
```

Node 24 is what we tested (it runs `.ts` files directly; Node 22.18+ does too).

### Use it: ES module / TypeScript

A complete host: history over HTTP, live prices over a WebSocket, and a cleanup function for when the view unmounts. The same code is type-checked in the repo as [`demo/host-example.ts`](demo/host-example.ts).

```ts
import { createChart, FeedClient } from 'tickframe';

export function mountChart(el: HTMLElement, symbol = 'BTC/USD') {
  const chart = createChart(el, { symbol, timeframe: '1m', continuous: true });

  chart.on('requestHistory', async ({ symbol, timeframe, before, count }) => {
    try {
      const q = new URLSearchParams({ symbol, tf: timeframe, count: String(count), ...(before ? { before: String(before) } : {}) });
      const res = await fetch(`/api/history?${q}`);
      const { bars } = await res.json();                     // [{time (ms), open, high, low, close, volume?}]
      if (before === null) chart.setHistory(bars, { timeframe });
      else chart.prependHistory(bars, { timeframe, exhausted: bars.length === 0 });
    } catch {
      chart.historyFailed(before);                           // the chart backs off and retries
    }
  });

  // FeedClient speaks Twelve Data's protocol: reconnects, heartbeats, resubscribes, orders minute stamps.
  const feed = new FeedClient({
    url: 'wss://your.host/ws',
    symbols: [symbol],
    onTick: (_sym, tick) => chart.pushTick(tick),
    onStatus: (s) => chart.setFeedStatus({ state: s.state === 'open' ? 'live' : s.state === 'stopped' ? 'offline' : s.state, attempt: s.attempt, retryAt: s.retryAt }),
    onReconnect: () => chart.noteReconnect(),
  });
  feed.start();

  // Your own socket instead? Parse it first: chart.pushTick({ time: msg.timestamp, price: msg.price }) (seconds or ms).

  return () => {          // unmount: the host stops what it created, the chart releases what it created
    feed.stop();
    chart.destroy();
  };
}
```

### Use it: plain script tag, no build step

```html
<div id="c" style="height:400px"></div>
<script src="tickframe.iife.js"></script>
<script>
  (function () {
    const chart = Tickframe.createChart(document.getElementById('c'), { symbol: 'ETH/USD' });
    // same API as above: chart.setHistory(...), chart.pushTick(...), chart.destroy()
  })();
</script>
```

[`demo/embed.html`](demo/embed.html) is the complete live version (history, live feed, unmount on `pagehide`, remount on back/forward cache restore), with nothing reachable from `window`. Same-origin iframes and WebViews that load the page directly work; the demo server sends `X-Frame-Options: SAMEORIGIN`, so a page on another origin cannot frame it (self-host the script instead).

## API

| Call | Purpose |
|---|---|
| `createChart(el, options)` | Mounts two canvases in `el`. Options: `symbol`, `timeframe`, `theme`, `timeZone` (`'local'`/`'UTC'`), `pricePrecision`, `chartType` (`'candles'`, `'hollow'`, `'line'`), `barSpacing`, `rightOffset`, `volume`, `gapMarkers`, `xray`, `historyChunk`, `maxBars`, `sourceLabel`, `continuous` (24/7 market: every absent interval is a gap), `touchAction`. |
| `setHistory(bars, {timeframe?, formingLast?})` | Replaces a timeframe's bars. Input is sanitized: sorted, de-duplicated, high/low repaired, non-finite bars dropped. Live bars newer than the history are kept. Times are epoch milliseconds (seconds are accepted and converted). |
| `prependHistory(bars, {timeframe?, exhausted?})` | Older page for infinite scroll; the view stays on the same bars. |
| `pushTick({time, price, volume?, dayVolume?, id?})` | One live event. Returns `applied`, `duplicate`, `stale` or `invalid`. |
| `pushBar(bar)` | For feeds that stream bars instead of ticks. Non-finite bars are ignored. |
| `applyBackfill(bars, {timeframe?, fillMissing?})` | Authoritative bars for an on-screen range: heals missing bars, settles closed ones. Returns `{healed, settled, corrected}`. |
| `setTimeframe(tf)` / `setSymbol(sym)` | `1m 5m 15m 30m 1h 4h 1D`. The switch keeps the centred moment while it is in loaded history. A new symbol resets the price scale. |
| `setFeedStatus(s)` / `noteReconnect()` / `historyFailed(before, {timeframe?})` | The host reports transport state; the chart shows it. Failed or empty history is retried with backoff (1 s … 30 s). |
| `addIndicator('ema'\|'sma', period)` / `removeIndicator(id)` | Overlays. |
| `setMeasureMode(on)`, `getRangeStats(from, to)` | Measure tool; the same statistics headless for bars opening in `[from, to]` (`null` if none). |
| `describe()` | What is on screen as JSON, for agents and tests (see above). |
| `resize(w?, h?)`, `fitContent()`, `scrollToRealtime()`, `resetView()`, `getVisibleRange()` | View control. A ResizeObserver handles the usual case. |
| `getIntegrity()`, `getStats()`, `getBars(from?, to?, {timeframe?})` | Counters, frame timings, **copies** of bars. |
| `on(event, fn)` → `unsubscribe` | `crosshair`, `viewport`, `requestHistory`, `gap`, `measure`, `timeframe`, `mode`. |
| `destroy()` | Idempotent. Releases every listener, observer, timer and frame the chart created. Later mutations are ignored; reads return empty values. The host stops what it created itself (its socket, its timers), as in `mountChart` above. |

**The demo app** is a phone-first shell: full-screen chart, five equal tabs (Chart, Guide, Live, Lab, Agent), a Refresh button that reloads bars and resets zoom, and automatic reconnect and backfill when a phone wakes. Desktop shows the same sections as tabs beside the chart.

**Input:** drag to pan, wheel or pinch to zoom (anchored under the cursor or fingers once you have panned into history; while following live data the newest bar stays anchored so it never slides off), drag the price axis to scale it, drag the time axis to zoom, double-click an axis to reset. Long-press (touch) for the crosshair; click or tap a candle to X-ray it in `'click'` mode; Shift+drag or Measure mode to measure. The demo keeps its tools in the ☰ Tools menu, one active at a time. Keys: ← → pan, + − zoom, Home (zoom out as far as 0.5 px per bar allows), End (back to live), Esc, M. Kinetic scrolling. On narrow plots (phones) the legend is compact and the X-ray card is not drawn.

## Architecture

```
            host app (demo/main.ts, embed.html, a WebView, a test)
                 │  createChart / setHistory / pushTick / on(...) / describe()
┌────────────────▼─────────────────────────────────────────────────────┐
│ src/dom      browser glue: canvases, ResizeObserver, DPR watch,      │
│              pointer/wheel/keyboard input, rAF scheduler, Disposer   │
├──────────────────────────────────────────────────────────────────────┤
│ src/render   Canvas 2D interpreter for the display list,             │
│              device-pixel snapping, text measure cache               │
├──────────────────────────────────────────────────────────────────────┤
│ src/core     PORTABLE: no DOM, no timers, no globals                 │
│   state      ChartModel (view, crosshair, measure, feed status)      │
│   data       BarSeries (typed columns), Instrument (tick rules),     │
│              TickTape, sanitizeBars, indicators, rangeStats          │
│   math       time-scale (logical index), price-scale (nice ticks),   │
│              time-axis labels, gap rule, formatting                  │
│   frame      computeView → buildMain / buildOverlay → Cmd[] (data)   │
└──────────────────────────────────────────────────────────────────────┘
 src/feed   FeedClient (reconnect, backoff, heartbeat, watchdog), StampSequencer, chaos wrapper
 server/    Twelve Data proxy: REST history (cached, coalesced, budgeted) + one shared WS fanned out
```

The boundary between core and renderer is a **display list**: plain objects such as `{k:'rects', data:[...], color}`. The core never touches pixels, so it runs headless in Node (tests, benchmarks). A Flutter port would reimplement the 233-line interpreter as a `CustomPainter` and supply text metrics, input and scheduling; the mapping is in [docs/PORTING.md](docs/PORTING.md) (a proposal, not a shipped port). `tsconfig.core.json` type-checks `src/core` with `lib: ["ES2022"]` only, so DOM or timer use there fails the build. Two honest qualifications: `computeView` also records the axis width and last price range on the model (it is not a pure function), and local-time labels depend on the host's time zone.

## Update rules (the contract for messy feeds)

| Rule | Situation | Behaviour |
|---|---|---|
| R1 | Tick is malformed (non-finite time or price, price ≤ 0) | Rejected, counted `invalid`. |
| R2 | Exact repeat (same provider id, or same stamp + price + volume fields) within the last 4,096 events | Dropped, counted `duplicate`. Still proves the stream is alive. |
| R3 | Tick is newer than the last bar | Appends a bar. If buckets were skipped, a `gap` event fires with the exact missing interval. |
| R4 | Tick belongs to an existing live bar | Merged by event time: each bar keeps its first and last tick time, so a late tick can widen high/low and can set the open only if it is earlier than every tick seen, the close only if it is not earlier than the latest. For distinct event times the result does not depend on arrival order (property-tested). |
| R5 | Tick falls in a missing interval | Inserted in place, never appended; the view shifts so the screen does not jump. |
| R6 | Tick is older than the loaded window of a timeframe | `stale` for that timeframe (it may still update another, longer one); that range belongs to history paging. |
| R7 | Tick hits a closed history, healed or settled bar | Ignored: the authoritative aggregate wins. The tick is still recorded for Bar X-ray. |
| R8 | Backfill or settlement arrives | Missing closed bars are inserted (healed, if `fillMissing`); existing closed bars are replaced (settled, with corrections counted); the forming bar only widens high/low. |
| Ties | Two ticks with the same event time | The first to arrive keeps the open, the last to arrive takes the close. |
| Replays | No provider id, same stamp + price + volume as a recent tick | Treated as a replay and dropped. A genuine return to the same price inside the same stamp looks identical; then the close can lag by one price until the next distinct price, and settlement replaces the closed bar within about a minute. A provider id removes the ambiguity. |
| History | A history page arrives while live prices are already on screen | Live bars newer than the page are kept; a live bar at the page's last time widens it. The page's last bar is provisional unless its bucket closed more than a minute ago. |
| Feed | Provider stamps coarser than events (Twelve Data: per minute) | `StampSequencer` orders equal stamps by arrival without leaving the stamped minute. An older stamp keeps its raw time: it widens high/low and, by the tie rule, can take the close of that minute if it arrives last. |
| Gaps | Bars further apart than one interval | A gap on a 24/7 market (`continuous`). On a session market, intraday absences under 2 h are gaps and longer ones are closures; daily bars more than 4 days apart are gaps. One function (`isMissingInterval`) drives the seams, the counter and the docs. |

## Data hygiene, and what cannot be protected

- **No raw series in globals or the DOM.** Bars live in typed arrays inside closures. Legend, tooltips and axes are drawn on canvas; there is no node per bar and no `data-*` attributes. `getBars()` returns copies; `describe()` returns summaries. The demo exposes nothing on `window` unless `?debug=1` is set, and the embed keeps its variables inside a function.
- **Render only the view.** The visible index range comes from the viewport arithmetic (no scan); time lookups are binary searches. Below 2.5 px per bar, each device-pixel column of candles is drawn once as a high–low aggregate. Indicators are recomputed over the series when it changes (O(n), cached), not per frame.
- **Memory is capped on every path.** `maxBars` (default 50,000 per timeframe) is enforced after live ticks, bars, history, paging and backfill; paging stops at the cap. The tick tape holds 100,000 prices and the dedupe window 4,096 keys.
- **The API key never reaches the browser.** The server reads it from `.env`, and the browser only talks to `/api` and `/ws`. History pages are capped at 5,000 bars and dates are range-checked. There are per-client (90/min) and global (300/min) request budgets; the visitor address is taken from Cloudflare's header only when the request comes through the local tunnel. Identical requests are coalesced, symbols are capped per client (5) and upstream (12), WebSocket messages are capped at 4 KB, malformed requests are rejected without affecting other visitors, and the key is scrubbed from error messages.
- **Honest limits.** Anything a browser can draw, its user can copy: DevTools shows the `/api/history` JSON, and pixels can be screenshotted. Client-side measures only deter. Real protection is server-side: authenticated sessions, short-lived signed URLs, per-user entitlements and rate limits, aggregation (serve bars, not ticks), delayed data for unentitled users, and watermarking for leak attribution. This build does the rate limiting and leaves the rest as deployment work. The proxy itself serves anyone with the link.

## What we left out, on purpose

Drawing-tool zoo, 100-indicator catalogue, multi-pane layouts, order entry, AI predictions, framework wrappers (about 20 lines each on top of this API), WebGL. Chart types beyond candles, hollow candles and line: **footprint** charts need traded volume per price level and aggressor side, which a sampled ~1/s price stream does not contain (drawing one would be invention); **volume candles** need volume, which Twelve Data does not send for crypto, and variable widths break the logical-index axis; **Heikin-Ashi** replaces real prices with smoothed ones, which conflicts with a chart whose point is showing what really traded. See [docs/DECISIONS.md](docs/DECISIONS.md) for what we tried, rejected and why, and [docs/RESEARCH.md](docs/RESEARCH.md) for the comparison with TradingView, Lightweight Charts, Highcharts Stock, amCharts, ECharts, uPlot and D3.

## Repository map

```
src/core     portable engine (state, data, math, frame builders)     AGENTS.md          for coding agents
src/render   Canvas 2D display-list interpreter                       docs/CHECKLIST.md  brief → where → proof
src/dom      createChart, input, Disposer                             docs/DECISIONS.md  tried / rejected / why
src/feed     FeedClient, StampSequencer, chaos wrapper                docs/RESEARCH.md   competitor study
server       Twelve Data proxy (REST + WS fan-out)                    docs/PORTING.md    Flutter mapping
demo         app, lifecycle harness, script-tag embed                 docs/DEMO.md       live demo run
bench        headless frame benchmark                                 test/              node:test suites
```
