# Research: what existing tools do, where they get awkward, what we took

Written for engineers judging whether the feature set was chosen deliberately. Statements describe the public APIs and documented behaviour of each tool as we understand them. Where we did not verify something hands-on, we say so.

## Summary

| Tool | Strong at | Awkward for a live, messy feed | We took | We avoided |
|---|---|---|---|---|
| **TradingView** (app) | Interaction polish, logical time axis (no weekend holes), measure ruler, drawing tools | You cannot see what the feed did: no duplicate, out-of-order or gap reporting. The ruler shows change, %, bars and time, not risk. Intrabar order exists only in the strategy tester (Bar Magnifier, paid plans), not on the chart. | Logical-index time axis, right offset, axis labels on crosshair, "go live" affordance | Drawing-tool zoo, indicator catalogue |
| **Lightweight Charts** | Small, fast canvas financial charts; clean `setData` / `update` API | `series.update()` only changes the last bar or appends a newer one. An older time throws (`Cannot update oldest data…`), so out-of-order and late ticks are the host's problem. There is no concept of a missing interval: the host must insert whitespace points. Paging history means calling `setData` again with the merged array. | API shape (create, set, update, remove), logical range idea | Putting ordering rules on the host |
| **Highcharts Stock** | Navigator, range selector, `dataGrouping` (aggregation when zoomed out), `gapSize` (break lines over missing data) | SVG-first rendering (the boost module adds WebGL for large series). A commercial licence. `addPoint` appends; correcting history is a host job. | `gapSize` → our gap seams; `dataGrouping` → our per-pixel LOD | SVG node per point; navigator chrome |
| **amCharts 5** (stock) | Full stock-chart product: drawing tools, indicators, periods | Heavy bundle and a large API surface for an embeddable engine. A commercial licence. | Nothing specific: its scope is what we chose *not* to build | Breadth over depth |
| **ECharts** | Many chart types, `dataZoom`, canvas or SVG | Streaming usually means re-setting series data through `setOption`. Candlesticks are one series type among many, with no finance-specific feed semantics. | Nothing beyond the general idea of a declarative option object for themes | Generic option tree; full-data re-sets per tick |
| **uPlot** | Very small and very fast; columnar data (`[xs, ys…]`); canvas | `setData` replaces everything. Candlesticks come from plugins or examples. The x axis is time-proportional, so markets with sessions show empty gaps unless you remap. | Columnar data layout (we use typed arrays per column); measuring performance as a feature | Time-proportional axis |
| **D3** | Scales, ticks, total control | A toolkit, not a chart: interaction, streaming, LOD and lifecycle are all yours to build. SVG-oriented. | "Nice" tick steps (1, 2, 2.5, 5 × 10ᵏ), scale thinking | SVG for dense series |

## What none of them ships out of the box (as far as we found)

1. **Explicit, inspectable feed semantics.** Every library above either rejects disorder (Lightweight Charts throws on old updates) or leaves it to the host. None reports to the user what happened: duplicates dropped, ticks arriving late, bars healed, live candles corrected. We made these rules part of the engine's contract (README, rules R1–R8) and shipped a test that shuffles arrival order 300 times.
2. **Gaps that stay honest.** A missing interval either disappears silently (logical axes) or becomes empty space (time axes). We draw a seam labelled "N missing", explain it on hover, and heal it from REST when the provider publishes the bar.
3. **The inside of a candle.** OHLC hides the order of the high and the low. The question "would my stop or my target have hit first?" is answerable from lower-timeframe data that the chart often already has. Bar X-ray puts that on hover.
4. **Risk on a selection.** Drag-to-measure tools report the move. Traders also want what it cost to hold: max drawdown, run-up, realized volatility, and whether the move was a trend or chop (efficiency ratio).

## Feed observations (Twelve Data, measured during the build)

- **Duplicates:** 89 of the first 168 WebSocket frames repeated an earlier frame exactly (same stamp, same price). Whether they are re-sends or an unchanged price reported again cannot be told apart, and neither changes a bar.
- **Coarse stamps:** every BTC/USD frame within a minute carried the same `timestamp` (the minute start), at roughly one frame per second. Ordering by stamp alone cannot order events inside a bar, and "out-of-order" is only detectable across minute boundaries. This led to `StampSequencer` (see DECISIONS D9).
- **REST lag:** about a minute after it closes, the 1-minute bar is still absent from `time_series`. A first live tick right after loading history therefore usually reveals a one-bar gap. Healing must retry, and recent pages must not be cached for long (DECISIONS D11).
- **No volume** for crypto on either REST or WS in this plan, so the volume pane hides itself when every bar has zero volume.
- **Weekend:** crypto streams 24/7; stocks and forex mostly sent nothing or a constant price on a Sunday. The demo defaults to BTC/USD.

## What we deliberately did not research further

WebGL renderers (deck.gl, SciChart): the bottleneck at these sizes is not fill rate (see the benchmark in README), and WebGL complicates text, which a financial chart is full of.
