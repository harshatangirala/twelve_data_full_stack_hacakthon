# Decisions: what we tried, what we rejected, why

Each entry has the decision, the alternatives, and the reason. "Tried" means we built or ran it and changed course because of what we saw; "considered" means we rejected it on paper.

## Architecture

**D1. Canvas 2D, two layers (main + overlay).**
Rejected SVG: a node per bar means O(n) DOM, layout cost on every tick, and raw prices in DOM attributes (a data-hygiene problem in itself). Rejected WebGL: fill rate is not our bottleneck (0.6 ms per tick + frame with 50k bars), text rendering is hard, and Flutter's `Canvas` maps 1:1 to Canvas 2D but not to WebGL. Two layers mean a crosshair move redraws only the overlay; the candles stay put.

**D2. The core emits a display list (plain draw commands), and a thin renderer interprets it.**
The alternative was core code calling `ctx.fillRect` directly. That would tie the math to the browser. With a display list, the core runs in Node (38 tests and a benchmark with no DOM), and a Flutter port reimplements one ~230-line interpreter instead of the engine. `tsconfig.core.json` compiles `src/core` with `lib: ["ES2022"]` only, so a stray `document` or `setTimeout` fails the build.

**D3. Logical-index time axis (bar i at x = plotW − (rightIndex − i) · spacing).**
Rejected a time-proportional axis: stocks would show empty nights and weekends, and zoom maths gets uneven. The index axis hides real feed holes, so we draw them back explicitly as gap seams (D7). Session breaks of 2 hours or more (or more than 4 days on 1D) are not flagged, because they are market closures, not feed faults.

**D4. Columnar typed arrays per series (`t, o, h, l, c, v, ft, lt` as Float64Array, `src` as Uint8Array).**
Rejected an array of bar objects: 50k objects is GC pressure on every reload, and columns are what the hot loops scan (visible range, autoscale, LOD). This maps directly to Dart `Float64List`. The cost is manual growth and insertion (`copyWithin`), which is about 40 lines.

**D5. Explicit tick rules in one place (`Instrument.applyTick`) rather than per-feature handling.**
The host should never need to know about out-of-order handling. Lightweight Charts, for example, throws on an update older than the last bar, and that pushes the problem onto every host. Rules R1–R8 are listed in the README and tested.

**D6. Order-independent bar merge via first/last tick time per bar (`ft`, `lt`).**
Considered "last arrival sets the close" (what a naive stream handler does): wrong as soon as anything arrives late. With `ft`/`lt`, the open is the price of the earliest tick seen and the close the latest, whatever the arrival order. A property test shuffles 40 ticks 300 times across 1m and 5m and compares bar for bar.

**D7. Never invent bars for missing intervals.**
Rejected forward-filling flat bars (a common default): it draws prices that never traded, and indicators then compute on fiction. A gap is a seam with "N missing" and a hover explanation, and it can be healed only with real data from REST.

## Feed realism (changed by what the live feed did)

**D8. Settlement: live candles are provisional; once a minute the closed bars are replaced by the provider's aggregate.**
Before this, a candle built from ~1 frame per second stayed whatever those frames said. Now the REST bar wins once published. We count `settled` and `corrected`, so a judge can watch the chart admit, for example, "2 live bars corrected". Settled bars ignore later ticks (R7).

**D9. Tried: trusting Twelve Data's stamp as the event time. Rejected after measuring: every frame inside a minute carries the same stamp.**
Consequences: out-of-order injection showed `0` live, because nothing can be "older" inside the minute, and Bar X-ray on the live bar would collapse to one instant. Fix: `StampSequencer` in the feed layer (provider-specific, so not in the core). Equal stamps are ordered by arrival and never leave their stamped minute; a frame with an older stamp keeps the raw stamp, so it can widen high/low but cannot claim the open or close. The raw identity travels as `id`, so exact repeats still dedupe.

**D10. Tried: dedupe on timestamp. Rejected:** the feed sends several *different* prices with the same stamp. The dedupe key is the provider id when present, else stamp + price + volume fields, inside a 4,096-event window (ring buffer + Set, O(1)).

**D11. Tried: caching any REST page that had `before`/`start` for 10 minutes. Rejected:** gap heals asked for a range the provider had not yet published, got an incomplete answer, and the cache kept serving it. Now only pages that end more than 2 hours ago are cached for 10 minutes; recent ranges live for 5 seconds. Heals retry at 4, 10, 20, 40 and 60 s. If the bar never appears, the gap stays visible: the chart says "still missing upstream", not a guess.

**D12. Tried: emitting `gap` only for the active timeframe. Rejected:** the hidden 1-minute series that feeds Bar X-ray on higher timeframes picked up holes nobody healed (our own counter caught it). Every loaded timeframe now reports and heals its own gaps.

**D12b. Found while testing the 2½-minute drop: the settlement pass quietly appended the dropped minutes from REST.** The data was right, but the bars were not counted as healed and the view did not advance while following live. Now every bar we never received live counts as healed (and gets the provenance mark), and the view follows. The "Auto-heal" switch governs hole filling everywhere: with it off, settlement still corrects bars we have but leaves holes visible; switching it on heals the open gaps at once.

**D13. Chaos injection sits below the feed client, inside a socket wrapper.**
Rejected injecting faults into the chart API directly: that would test our assumptions, not the transport. With the wrapper, the real client, sequencer and engine see disorder exactly as a flaky network delivers it. "Out-of-order" releases held frames after the minute closes, because with minute stamps that is the only disorder a client can observe (D9).

## Lifecycle and UX

**D14. Tried: a synchronous first paint inside `createChart()`. Kept, but it emitted `requestHistory` before the host could subscribe, so history never loaded.** Data requests now start one microtask after creation. The first paint stays synchronous (no blank flash), and `chart.on(...)` written on the next line always catches the first request.

**D14b. History failures back off inside the library (1 s, 2 s, 4 s … 30 s), reset on success.** Found reviewing failure paths: the chart re-asked for history on the next frame, so a rate-limited source (our server answers 429 past its budget) would be hit repeatedly. Every host gets the backoff without writing any.

**D15. A Disposer registry for every listener, observer, timer and animation frame.**
Every `addEventListener` goes through it, and `destroy()` runs it in reverse. It is proven by `harness.html`, which wraps the browser's own `addEventListener`, `setInterval`, `requestAnimationFrame` and `ResizeObserver` and counts what survives 60 destroy cycles (0).

**D16. No flicker, no layout jumps.**
Resize draws synchronously inside the ResizeObserver callback (no blank frame). The price axis only grows during a session, so a new digit never shifts the plot. Inserts and prepends shift the view by the inserted count, so the bars under your eyes do not move. Zoom anchors under the cursor, or at the last bar while following live data.

**D17. rAF dirty flags and a 1-second overlay-only ticker.**
Rejected redrawing on every tick: at about 1 tick per second it hardly matters, but a burst (reconnect replay, duplicate storm) would trigger one full draw per event. Ticks mark dirty; one frame draws everything pending. The 1 s ticker only redraws the overlay (badge age, bar-close countdown).

**D18. LOD below 2.5 px per bar: one high–low line per device-pixel column.**
This is the canvas analogue of Highcharts' `dataGrouping`. Zoomed fully out over 150k bars, a tick plus frame costs 1.9 ms.

**D19. Indicators are recomputed in full (O(n)) and cached by series version.**
Considered incremental EMA: correct only for appends. Late merges and heals rewrite the middle of the series, after which incremental state is wrong. A full recompute is a single pass over a typed array and stays inside the 1.9 ms frame above, so correctness wins.

**D20. Context-preserving timeframe switch: the centred moment stays centred.** The alternative (jump to live) loses the spot you were studying. While following live data, the switch stays live.

**D21. Narrow plots (phones, small embeds) use a compact legend and move the status badge to the bottom-left.** Found when testing at 390 px, where the legend ran under the badge.

**D22. Bug found by a test: max drawdown compared a bar's high with the same bar's low.** That assumes the high came first, which is exactly what a candle cannot tell you. It overstated drawdown (−17.5% vs −10% in the test). A bar's high now counts only against later lows; the open is the only point known to come first.

## Scope

**D23. Built:** candles and line, EMA/SMA, crosshair, pan, zoom, pinch, axis scaling, keyboard, timeframes 1m–1D, infinite history, Bar X-ray, Measure, the integrity layer, settlement, reconnect with backfill, chaos lab, lifecycle harness, script-tag embed.
**Rejected for this build:** drawing tools, an indicator catalogue, multi-pane layouts, order entry, AI predictions, framework wrappers, a navigator strip (vertical space on mobile; wheel and pinch do the job), WebWorkers (frame cost is already about 1 ms; a worker adds message copying and complexity for no visible gain at this scale).

## Data protection

**D24. The key stays on the server; the browser sees only our `/api` and `/ws`.** The server also enforces budgets and caps (README, "Data hygiene"). We do not claim the browser can hide data from its own user: anything drawn can be copied. Real protection is server-side (entitlements, signed short-lived URLs, aggregation, delay, watermarking), and is listed as deployment work.
