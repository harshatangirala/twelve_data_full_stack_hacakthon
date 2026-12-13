# AGENTS.md: working with Tickframe as a coding agent

For AI coding agents (and the people steering them) who need to embed, test or extend this chart without reading the whole source. Humans: the README says the same things at more length.

## Commands

| Task | Command | Notes |
|---|---|---|
| Install | `npm install` | Node 24 (runs `.ts` directly; 22.18+ also works) |
| Type-check | `npm run typecheck` | Whole repo, then `src/core` alone with `lib: ["ES2022"]` (no DOM, no timers) |
| Test | `npm test` | `node --test "test/**/*.test.ts"`, headless, about 1 s |
| Benchmark | `node bench/frame.bench.ts` | Headless CPU time per tick + frame build |
| Build | `npm run build` | `dist/` (ESM, IIFE, core-only, `.d.ts`) and `site/` (demo) |
| Run the demo | `node server/server.ts` | Needs `TWELVEDATA_API_KEY` in `.env`; serves http://localhost:8787 |

## Embed in five calls

```ts
import { createChart } from 'tickframe';            // or <script src="tickframe.iife.js"> → window.Tickframe
const chart = createChart(el, { symbol: 'BTC/USD', timeframe: '1m', continuous: true });
chart.on('requestHistory', async (req) => chart.setHistory(await loadBars(req), { timeframe: req.timeframe }));
chart.pushTick({ time: 1765620000, price: 87012.5 });  // seconds or ms; returns 'applied' | 'duplicate' | 'stale' | 'invalid'
chart.destroy();                                      // idempotent; releases every listener, timer, frame, observer
```

A fuller, type-checked host (history paging, live feed, unmount) is `demo/host-example.ts`. A no-build host is `demo/embed.html`.

## Reading the chart without pixels

`chart.describe()` returns JSON: symbol, timeframe, visible window (ISO times, bar count, following live or not), last bar and whether it is provisional, the visible window's change/high/low/proven drawdown/run-up/efficiency, the measured selection, the hovered bar with its X-ray verdict and minute-by-minute evidence (official, provisional, missing), indicator values, integrity counters, feed state, and `notes` (plain-language caveats). It never contains the raw series. Use it to assert in tests ("gapsOnScreen is 0 after the heal") or to answer a user's question about the view.

Other read paths: `getBars(from, to, {timeframe})` (copies), `getRangeStats(from, to)` (bars opening in `[from, to]`, `null` if none), `getIntegrity()`, `getStats()`, `getVisibleRange()`. Events: `crosshair`, `viewport`, `requestHistory`, `gap`, `measure`, `timeframe`, `mode`.

## Invariants you must not break

1. `src/core` imports nothing from the DOM, timers or Node. `npm run typecheck` enforces it.
2. Bars are never invented. A missing interval stays visible until real bars arrive (`applyBackfill`).
3. Tick rules R1–R8, ties, replays and the history-merge rule are in the README table and in `src/core/instrument.ts` / `bar-series.ts`. Change them only with a test.
4. The order of a bar's high and low is claimed only from complete one-minute bars with the extremes in different minutes, or from a complete sample of received prices (`ChartModel.intrabar`). Otherwise it is "unknown".
5. Drawdown and run-up are lower bounds: inside one bar only open → {high, low} → close is known.
6. Every browser resource goes through the `Disposer` in `src/dom/chart.ts`. `demo/harness.html?n=60` must still report zero.
7. The API key lives only in the server's `.env`. Never log it, commit it or send it to the browser.

## Where things are

`src/core/instrument.ts` tick rules · `src/core/bar-series.ts` columnar storage and history merge · `src/core/model.ts` state, actions, `intrabar`, `describe` · `src/core/frame.ts` draw commands · `src/core/range-stats.ts` Measure statistics · `src/core/timeframe.ts` buckets and the gap rule · `src/dom/chart.ts` public API · `src/feed/` socket client, stamp sequencer, chaos wrapper · `server/server.ts` proxy · `test/review.test.ts` and `test/review2.test.ts` regressions from two independent reviews · `demo/` phone-first app shell (tabs, refresh, wake recovery) · `demo/llms.txt` how an agent drives the demo.
