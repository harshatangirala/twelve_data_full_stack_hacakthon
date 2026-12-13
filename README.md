# Tickframe

A real-time financial charting engine written from scratch in TypeScript: no charting library, no framework, zero runtime dependencies. It streams live Twelve Data prices, and it stays correct when the feed misbehaves.

**Live demo:** https://casey-minister-technology-butler.trycloudflare.com · **Lifecycle harness:** [https://casey-minister-technology-butler.trycloudflare.com/harness.html](https://casey-minister-technology-butler.trycloudflare.com/harness.html) · **Script-tag embed:** [https://casey-minister-technology-butler.trycloudflare.com/embed.html](https://casey-minister-technology-butler.trycloudflare.com/embed.html)

<sub>Served by `server/server.ts` through a Cloudflare tunnel (`RUN_PUBLIC.cmd`). If the tunnel is restarted the address changes; run it locally with the quick start below.</sub>

![Tickframe: live BTC/USD 5m with Instant Measure, Bar X-ray, and the integrity panel](docs/img/tickframe.jpg)

| | |
|---|---|
| Library size | **22.2 KB** gzip (full), **15.4 KB** gzip (portable core only) |
| Runtime dependencies | **0** (the server uses `ws`); type declarations included (`dist/types`), checked from a consumer project under `bundler` and `node16` resolution |
| Tests | **37** (`npm test`), including a 300-shuffle order-independence property test |
| Lifecycle | 60 mount → feed → drag → zoom → resize → switch timeframe → `destroy()` cycles: **0** listeners, timers, animation frames, observers or canvases left |
| Frame cost | 0.6 ms per tick + frame with 50k bars loaded; 1.9 ms zoomed fully out over 150k bars (`node bench/frame.bench.ts`) |

---

## Why this exists

Most charting libraries assume a clean feed. Real feeds are not clean. In this session **89 of the first 168** Twelve Data stream frames repeated an earlier frame exactly (same stamp, same price), and every crypto frame inside a minute carried **the same timestamp**. The REST API also publishes a closed bar about a minute late. A chart that trusts the feed either draws wrong candles or silently papers over holes.

Tickframe treats feed integrity as a feature:

1. **Explicit update rules** for duplicates, out-of-order ticks, late inserts, stale ticks and authoritative history (below). They are tested, not implied.
2. **Never invent data.** A missing interval is drawn as a visible seam ("2 missing"), never as a flat bar, and is healed from REST when the provider publishes it.
3. **Settlement.** Live candles are provisional. Once a minute, closed bars are replaced by Twelve Data's official aggregate. The chart counts how often the live candle was wrong, marks those bars with a small amber dot, and on hover shows what the live candle said versus the official bar.

## Capabilities TradingView does not offer (or makes awkward)

| Capability | What it does | Why a trader cares |
|---|---|---|
| **Bar X-ray** | Hover any candle on 5m and above to see the price path *inside* it, from recorded ticks or 1-minute bars, and which extreme came first. | A candle hides the order of its high and low. "Did my stop or my target hit first?" is the backtesting question a candle cannot answer. TradingView reserves intrabar order for its strategy tester (Bar Magnifier), not for the chart you look at. |
| **Instant Measure** | Turn on Measure and drag across bars (with a mouse, Shift+drag works any time) to get % change, max drawdown, max run-up, annualized realized volatility, trend efficiency (Kaufman ER) and up/down bar counts. | TradingView's ruler gives price change, %, bar count and time span. Risk (drawdown, volatility) and trend quality need a script. |
| **Feed integrity layer** | A live status badge (LIVE, quiet Ns, reconnecting in Ns, attempt N), gap seams with tooltips, healed-bar marks, and counters for duplicates, out-of-order, late merges, settlements and corrections. | You can tell a quiet market from a broken feed, and see what the chart did with bad data. |
| **Context-preserving timeframe switch** | Switching 1m → 1h → 5m keeps the same moment in the centre of the screen. | You do not lose the spot you were studying. |

The demo's **Chaos lab** breaks the feed on purpose (duplicate bursts, out-of-order delivery, a 2½-minute drop, a killed socket) underneath the client, so the engine sees real disorder.

## Quick start

```bash
npm install
cp .env.example .env        # put TWELVEDATA_API_KEY=... in it; the key never reaches the browser
npm run build               # dist/ (library) and site/ (demo)
node server/server.ts       # http://localhost:8787
npm test                    # 37 tests, Node 22.6+ (native TypeScript)
npm run typecheck           # also proves src/core compiles with NO DOM types
```

### Use it: ES module / TypeScript

```ts
import { createChart } from 'tickframe';

const chart = createChart(document.getElementById('chart')!, { symbol: 'BTC/USD', timeframe: '1m' });

chart.on('requestHistory', async ({ symbol, timeframe, before, count }) => {
  const bars = await myApi.history(symbol, timeframe, count, before);  // [{time, open, high, low, close, volume?}]
  before === null ? chart.setHistory(bars) : chart.prependHistory(bars, { exhausted: bars.length === 0 });
});

socket.onmessage = (e) => chart.pushTick({ time: e.timestamp, price: e.price });  // seconds or ms
chart.setFeedStatus({ state: 'reconnecting', attempt: 2, retryAt: Date.now() + 2000 });
chart.destroy();  // releases every listener, observer, timer and animation frame
```

### Use it: plain script tag, no build step

```html
<div id="c" style="height:400px"></div>
<script src="tickframe.iife.js"></script>
<script>
  const chart = Tickframe.createChart(document.getElementById('c'), { symbol: 'ETH/USD' });
  // same API as above: chart.setHistory(...), chart.pushTick(...), chart.destroy()
</script>
```

`embed.html` is a complete live example in about 20 lines. The same file works in an iframe or a WebView.

## API

| Call | Purpose |
|---|---|
| `createChart(el, options)` | Mounts two canvases in `el`. Options: `symbol`, `timeframe`, `theme`, `timeZone`, `pricePrecision`, `chartType`, `barSpacing`, `rightOffset`, `volume`, `gapMarkers`, `xray`, `historyChunk`, `maxBars`, `sourceLabel`, `touchAction`. |
| `setHistory(bars, {timeframe?})` | Replaces a timeframe's bars. Input is sanitized: sorted, de-duplicated, high/low repaired, non-finite bars dropped. |
| `prependHistory(bars, {exhausted?})` | Older page for infinite scroll; the view stays on the same bars. |
| `pushTick({time, price, volume?, dayVolume?, id?})` | One live event. Returns `applied`, `duplicate`, `stale` or `invalid`. |
| `pushBar(bar)` | For feeds that stream bars instead of ticks. |
| `applyBackfill(bars)` | Authoritative bars for an on-screen range: heals missing bars, settles closed ones. Returns `{healed, settled, corrected}`. |
| `setTimeframe(tf)` / `setSymbol(sym)` | `1m 5m 15m 30m 1h 4h 1D`. The switch keeps the centred moment. |
| `setFeedStatus(s)` / `noteReconnect()` / `historyFailed(before)` | The host reports transport state; the chart shows it. |
| `addIndicator('ema'\|'sma', period)` / `removeIndicator(id)` | Overlays. |
| `setMeasureMode(on)`, `getRangeStats(from, to)` | Measure tool; the same statistics are available headless. |
| `resize(w?, h?)`, `fitContent()`, `scrollToRealtime()`, `getVisibleRange()` | View control. A ResizeObserver handles the usual case. |
| `getIntegrity()`, `getStats()`, `getBars(from?, to?)` | Counters, frame timings, **copies** of bars. |
| `on(event, fn)` → `unsubscribe` | `crosshair`, `viewport`, `requestHistory`, `gap`, `measure`, `timeframe`. |
| `destroy()` | Idempotent. Every later call is a no-op. |

**Input:** drag to pan, wheel or pinch to zoom (anchored under the cursor or fingers), drag the price axis to scale it, drag the time axis to zoom, double-click an axis to reset. Long-press (touch) to inspect; Shift+drag or Measure mode to measure. Keys: ← → pan, + − zoom, Home/End, Esc, M. Kinetic scrolling.

## Architecture

```
            host app (demo/main.ts, embed.html, a WebView, a test)
                 │  createChart / setHistory / pushTick / on(...)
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
│              time-axis labels, formatting                            │
│   frame      computeView → buildMain / buildOverlay → Cmd[] (data)   │
└──────────────────────────────────────────────────────────────────────┘
 src/feed   FeedClient (reconnect, backoff, heartbeat, watchdog), StampSequencer, chaos wrapper
 server/    Twelve Data proxy: REST history (cached, coalesced, budgeted) + one shared WS fanned out
```

The boundary between core and renderer is a **display list**: plain objects such as `{k:'rects', data:[...], color}`. The core never touches pixels, so it runs headless in Node (tests, benchmarks) and ports to Flutter's `CustomPainter` command by command (see [docs/PORTING.md](docs/PORTING.md)). `tsconfig.core.json` type-checks `src/core` with `lib: ["ES2022"]` only, so any DOM or timer use there fails the build.

## Update rules (the contract for messy feeds)

| Rule | Situation | Behaviour |
|---|---|---|
| R1 | Tick is malformed (non-finite time or price, price ≤ 0) | Rejected, counted `invalid`. |
| R2 | Exact repeat (same provider id, or same stamp + price + volume) within the last 4,096 events | Dropped, counted `duplicate`: it carries no new information. Still proves the stream is alive. |
| R3 | Tick is newer than the last bar | Appends a bar. If buckets were skipped, a `gap` event fires with the exact missing interval. |
| R4 | Tick belongs to an existing live bar | Merged **order-independently**: each bar keeps its first and last tick time, so a late tick can lower the open time or extend high/low, but can only set the close if it is genuinely the latest. Any arrival order gives the same OHLC (property-tested). |
| R5 | Tick falls in a missing interval | Inserted in place, never appended; the view shifts so the screen does not jump. |
| R6 | Tick is older than the loaded window | `stale`; that range belongs to history paging. |
| R7 | Tick hits a closed history, healed or settled bar | Ignored: the authoritative aggregate wins. |
| R8 | Backfill or settlement arrives | Missing closed bars are inserted (healed); existing closed bars are replaced (settled, with corrections counted); the forming bar only widens high/low. |
| Feed | Provider stamps coarser than events (Twelve Data: per minute) | `StampSequencer` orders equal stamps by arrival without leaving the stamped minute. Older stamps stay raw, so they can widen high/low but never claim the open or close. |

## Data hygiene, and what cannot be protected

- **No raw series in globals or the DOM.** Bars live in typed arrays inside closures. Legend, tooltips and axes are drawn on canvas; there is no node per bar and no `data-*` attributes. `getBars()` returns copies. The demo exposes nothing on `window` unless `?debug=1` is set.
- **Render only the view.** The visible range is binary-searched. Below 2.5 px per bar, each device-pixel column is drawn once as a high–low aggregate (LOD).
- **The API key never reaches the browser.** The server reads it from `.env`, and the browser only talks to `/api` and `/ws`. History pages are capped at 5,000 bars. There are per-IP and global request budgets, identical requests are coalesced, symbols are capped per client and upstream, and the key is scrubbed from error messages.
- **Honest limits.** Anything a browser can draw, its user can copy: DevTools shows the `/api/history` JSON, and pixels can be screenshotted. Client-side measures only deter. Real protection is server-side: authenticated sessions, short-lived signed URLs, per-user entitlements and rate limits, aggregation (serve bars, not ticks), delayed data for unentitled users, and watermarking for leak attribution. This build does the rate limiting and leaves the rest as deployment work.

## What we left out, on purpose

Drawing-tool zoo, 100-indicator catalogue, multi-pane layouts, chart-type zoo, order entry, AI predictions, framework wrappers (about 20 lines each on top of this API), and WebGL. Each is either already done well by existing tools or not needed to prove the engine. See [docs/DECISIONS.md](docs/DECISIONS.md) for what we tried, rejected and why, and [docs/RESEARCH.md](docs/RESEARCH.md) for the comparison with TradingView, Lightweight Charts, Highcharts Stock, amCharts, ECharts, uPlot and D3.

## Repository map

```
src/core     portable engine (state, data, math, frame builders)     docs/CHECKLIST.md  brief → where → proof
src/render   Canvas 2D display-list interpreter                       docs/DECISIONS.md  tried / rejected / why
src/dom      createChart, input, Disposer                             docs/RESEARCH.md   competitor study
src/feed     FeedClient, StampSequencer, chaos wrapper                docs/PORTING.md    Flutter mapping
server       Twelve Data proxy (REST + WS fan-out)                    bench/             headless frame benchmark
demo         app, lifecycle harness, script-tag embed                 test/              node:test suites
```
