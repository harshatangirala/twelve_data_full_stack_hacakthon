# Research: what existing tools do, where they get awkward, what we took

Written for engineers judging whether the feature set was chosen deliberately. Statements describe each tool's public documentation, linked below. We did not run a common benchmark across the tools; where a claim is about workflow (what a user has to do), we say so. An independent review before the freeze corrected four of our earlier claims; the corrections are marked.

## Summary

| Tool | Strong at | Awkward for a live, messy feed | We took | We avoided |
|---|---|---|---|---|
| **TradingView** (app) | Interaction polish, logical time axis (no weekend holes), Date & Price Range tools, drawing tools, Pine scripting | Nothing on the chart tells you what the feed did (duplicates, late ticks, missing or restored bars, live candles later corrected). Intrabar data exists, but through Pine (`request.security_lower_tf`) and the strategy tester's Bar Magnifier, not on hover. *(Corrected: we earlier wrote "strategy tester only".)* The range tools report change, %, bars, time and volume; risk and trend quality need a script. | Logical-index time axis, right offset, axis labels on crosshair, "go live" affordance | Drawing-tool zoo, indicator catalogue |
| **Lightweight Charts** 5.x | Small, fast canvas financial charts; clean `setData` / `update` API | `update()` appends or replaces the newest point; with `historicalUpdate = true` it can also replace an existing older point. *(Corrected: we earlier wrote that older updates always throw.)* Inserting a point between existing ones, deduplicating a feed, or ordering late ticks is still the host's job, and missing intervals have to be represented by the host (whitespace points). | API shape (create, set, update, remove), logical range idea | Putting feed-ordering rules on the host |
| **Highcharts Stock** | Navigator, range selector, `dataGrouping` (aggregation when zoomed out), `gapSize` (break lines over missing data) | SVG-first rendering (the boost module adds WebGL). Licensing depends on use. `addPoint` can insert by x *(corrected: we earlier wrote "append-only")*; feed semantics (dedupe, late-tick rules, provenance) remain the host's. | `gapSize` → our gap seams; `dataGrouping` → our per-pixel candle aggregation | Navigator chrome |
| **amCharts 5** (stock) | Full stock-chart product: drawing tools, indicators, periods | A large API surface for an embeddable engine. Free use with an amCharts link; a paid licence removes it *(corrected: we earlier wrote "commercial licence")*. We did not measure its bundle size. | Nothing specific: its scope is what we chose *not* to build | Breadth over depth |
| **ECharts** | Many chart types, `dataZoom`, canvas or SVG | Streaming goes through `setOption`, which merges changes. Candlesticks are one series type among many, with no finance-specific feed semantics. | The idea of a declarative option object for themes | A generic option tree for a finance engine |
| **uPlot** | Very small and very fast; columnar data (`[xs, ys…]`); canvas | `setData` replaces the data. Candlesticks come from plugins or examples. An ordinal x axis is available (`distr: 2`), so session gaps can be collapsed. | Columnar data layout (typed arrays per column); measuring performance as a feature | — |
| **D3** | Scales, ticks, total control, SVG and Canvas output | A toolkit, not a chart: interaction, streaming, aggregation and lifecycle are all yours to build. Its tick steps are 1, 2 and 5 × 10ᵏ. | Scale thinking; "nice" tick steps (we add 2.5 × 10ᵏ, which suits prices) | — |

## What we did not find out of the box (workflow, not impossibility)

1. **Inspectable feed provenance.** None of the tools above reports to the viewer which bars were missing, restored from the provider, or built live and later corrected by the official bar. We made the rules part of the engine's contract (README, R1–R8, ties, replays) and show their effects on the chart and in counters.
2. **Gaps that stay honest.** A missing interval either disappears silently (logical axes) or becomes empty space (time axes). We draw a seam labelled "N missing", explain it on hover, and heal it from REST when the provider publishes the bar.
3. **Risk on a selection in one drag.** Range tools report the move. Traders also want what it cost to hold: the drawdown and run-up the bars prove, realized volatility, and whether the move was a trend or chop (efficiency ratio). Elsewhere that is a script.
4. **The inside of a candle on hover.** OHLC hides the order of the high and the low. Lower-timeframe bars can settle it when the extremes fall in different minutes; Bar X-ray says so, or says "unknown".
5. **A chart an agent can read.** `describe()` returns the view as JSON (summaries and caveats, not the series). We found no equivalent in these tools' public APIs.

## Sources

TradingView: [intrabar data in Pine](https://www.tradingview.com/pine-script-docs/faq/other-data-and-timeframes/), [Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/), [Date and Price Range tools](https://www.tradingview.com/support/solutions/43000516996-date-and-price-range-drawing-tools/) · Lightweight Charts: [ISeriesApi 5.2](https://tradingview.github.io/lightweight-charts/docs/5.2/api/interfaces/ISeriesApi) · Highcharts: [Series API](https://api.highcharts.com/class-reference/Highcharts.Series), [data grouping](https://www.highcharts.com/docs/stock/data-grouping), [licence](https://www.highcharts.com/license) · amCharts: [download and licensing](https://www.amcharts.com/download/) · ECharts: [dynamic data](https://echarts.apache.org/handbook/en/how-to/data/dynamic-data/) · uPlot: [type declarations](https://raw.githubusercontent.com/leeoniya/uPlot/master/dist/uPlot.d.ts) · D3: [ticks](https://d3js.org/d3-array/ticks).

## Feed observations (Twelve Data, measured during the build)

These are our own observations on one day with this plan, not provider guarantees.

- **Duplicates:** in a sample of 168 WebSocket frames, 89 repeated an earlier frame exactly (same stamp, same price). Whether they are re-sends or an unchanged price reported again cannot be told apart.
- **Coarse stamps:** every BTC/USD frame within a minute carried the same `timestamp` (the minute start), at roughly one frame per second. Ordering by stamp alone cannot order events inside a bar. This led to `StampSequencer` (DECISIONS D9), and to Bar X-ray never presenting received-price times as trade times.
- **REST lag:** about a minute after it closes, the 1-minute bar was still absent from `time_series`. A first live tick right after loading history therefore usually reveals a one-bar gap. Healing must retry, and recent pages must not be cached for long (D11).
- **No volume** for crypto on REST or WS in this plan, so the volume pane hides itself when every bar has zero volume.
- **Weekend:** crypto streams 24/7. The demo defaults to BTC/USD.

## What we deliberately did not research further

WebGL renderers (deck.gl, SciChart): our measured frame build is about 1–2 ms of CPU at these sizes, and WebGL complicates text, which a financial chart is full of. We did not measure GPU fill rate, so this is a judgement about where our time went, not a proof.
