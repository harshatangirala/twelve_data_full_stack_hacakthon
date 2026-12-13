# Decisions: what we tried, what we rejected, why

Each entry has the decision, the alternatives, and the reason. "Tried" means we built or ran it and changed course because of what we saw; "considered" means we rejected it on paper. D25 onwards came out of an independent review of the code and the live demo by a second AI agent (OpenAI Codex) about four hours before the freeze; D32 lists what we accepted from it and what we did not.

## Architecture

**D1. Canvas 2D, two layers (main + overlay).**
Considered SVG: one node per bar means O(n) DOM and layout work, and prices in DOM attributes unless you batch marks into paths, which gives up most of what SVG offers. Considered WebGL: our frame build costs about 1–2 ms of CPU at 50k–150k bars, text is hard in WebGL, and Flutter's `Canvas` is close to Canvas 2D but far from WebGL. We did not benchmark SVG or WebGL ourselves. Two layers mean a crosshair move redraws only the overlay; the candles stay put.

**D2. The core emits a display list (plain draw commands), and a thin renderer interprets it.**
The alternative was core code calling `ctx.fillRect` directly. That would tie the math to the browser. With a display list, the core runs in Node (69 tests and a benchmark with no DOM), and a Flutter port reimplements one ~230-line interpreter plus text metrics, input and scheduling, instead of the engine. `tsconfig.core.json` compiles `src/core` with `lib: ["ES2022"]` only, so a stray `document` or `setTimeout` fails the build.

**D3. Logical-index time axis (bar i at x = plotW − (rightIndex − i) · spacing).**
Rejected a time-proportional axis: stocks would show empty nights and weekends, and zoom maths gets uneven. The index axis hides real feed holes, so we draw them back explicitly as gap seams (D7) using one rule, `isMissingInterval`: on a 24/7 market (`continuous: true`, the demo sets it for crypto) every absent interval is a gap; on a session market, intraday absences under 2 hours are gaps and longer ones are closures, and daily bars more than 4 days apart are gaps (a weekend plus a holiday is 4 days). *Changed after review:* the renderer, the "gaps on screen" counter and the docs used to disagree, and BTC inherited the session-market guess.

**D4. Columnar typed arrays per series (`t, o, h, l, c, v, ft, lt` as Float64Array, `src` as Uint8Array).**
Rejected an array of bar objects: 50k objects is GC pressure on every reload, and columns are what the hot loops scan (visible range, autoscale, aggregation). This maps directly to Dart `Float64List`. The cost is manual growth and insertion (`copyWithin`), which is about 40 lines.

**D5. Explicit tick rules in one place (`Instrument.applyTick`) rather than per-feature handling.**
The host should never need to know about out-of-order handling. In the libraries we studied, deduplication and late-tick ordering are the host's job (Lightweight Charts can replace an existing historical point, but inserting between points and ordering a feed are left to the caller). Rules R1–R8 plus the tie, replay and history rules are listed in the README and tested.

**D6. Order-independent bar merge via first/last tick time per bar (`ft`, `lt`).**
Considered "last arrival sets the close" (what a naive stream handler does): wrong as soon as anything arrives late. With `ft`/`lt`, the open is the price of the earliest tick seen and the close the latest. A property test shuffles 40 distinct-time ticks 300 times across 1m and 5m and compares bar for bar. For ticks with identical times arrival order does matter (first keeps the open, last takes the close); the review showed our earlier "any arrival order" wording overclaimed, so the README now states the tie rule.

**D7. Never invent bars for missing intervals.**
Rejected forward-filling flat bars (a common default): it draws prices that never traded, and indicators then compute on fiction. A gap is a seam with "N missing" and a hover explanation, and it can be healed only with real data from REST.

## Feed realism (changed by what the live feed did)

**D8. Settlement: live candles are provisional; once a minute recent closed bars are replaced by the provider's aggregate.**
Before this, a candle built from ~1 frame per second stayed whatever those frames said. Now the REST bar wins once published. The pass fetches the latest 6 bars of the active timeframe and of the hidden 1-minute series, so it covers recent bars, not every bar ever built live. We count `settled` and `corrected`; corrected bars get an amber dot and the before → after values on hover.

**D9. Tried: trusting Twelve Data's stamp as the event time. Rejected after measuring: every frame inside a minute carries the same stamp.**
Consequences: out-of-order injection showed `0` live, because nothing can be "older" inside the minute, and Bar X-ray on the live bar would collapse to one instant. Fix: `StampSequencer` in the feed layer (provider-specific, so not in the core). Equal stamps are ordered by arrival and never leave their stamped minute; a frame with an older stamp keeps the raw stamp. The raw identity travels as `id`, so exact repeats still dedupe. The sequenced times are arrival order, not exchange time, so X-ray never prints them as trade times (D25).

**D10. Tried: dedupe on timestamp. Rejected:** the feed sends several *different* prices with the same stamp. The dedupe key is the provider id when present, else stamp + price + volume fields, inside a 4,096-event window (ring buffer + Set, O(1)). Known cost, stated in the README: without an id, a genuine return to the same price inside the same stamp looks like a replay and is dropped; settlement corrects the close within about a minute.

**D11. Tried: caching any REST page that had `before`/`start` for 10 minutes. Rejected:** gap heals asked for a range the provider had not yet published, got an incomplete answer, and the cache kept serving it. Now only pages that end more than 2 hours ago are cached for 10 minutes; recent ranges live for 5 seconds. Heals retry at 4, 10, 20, 40 and 60 s, checking the chart (not the last response) for the missing bars. If a bar never appears, the gap stays visible: the chart says "still missing upstream", not a guess.

**D12. Tried: emitting `gap` only for the active timeframe. Rejected:** the hidden 1-minute series that feeds Bar X-ray on higher timeframes picked up holes nobody healed (our own counter caught it). Every loaded timeframe now reports and heals its own gaps.

**D12b. Found while testing the 2½-minute drop: the settlement pass quietly appended the dropped minutes from REST.** The data was right, but the bars were not counted as healed and the view did not advance while following live. Now every bar we never received live counts as healed (and gets the provenance mark), and the view follows.

**D13. Chaos injection sits below the feed client, inside a socket wrapper.**
Rejected injecting faults into the chart API directly: that would test our assumptions, not the transport. With the wrapper, the real client, sequencer and engine see disorder as a flaky network delivers it. It acts between our server and the browser; the server's upstream connection is untouched. "Out-of-order" releases held frames after the minute closes, because with minute stamps that is the only disorder a client can observe (D9).

## Lifecycle and UX

**D14. Tried: a synchronous first paint inside `createChart()`. Kept, but it emitted `requestHistory` before the host could subscribe, so history never loaded.** Data requests now start one microtask after creation. The first paint stays synchronous (no blank flash), and `chart.on(...)` written on the next line always catches the first request.

**D14b. History failures back off inside the library (1 s, 2 s, 4 s … 30 s), reset on success.** Found reviewing failure paths: the chart re-asked for history on the next frame, so a rate-limited source would be hit repeatedly. *Extended after review (D27):* an empty answer backs off the same way.

**D15. A Disposer registry for every listener, observer, timer and animation frame the chart creates.**
Every `addEventListener` goes through it, and `destroy()` runs it in reverse. `harness.html` wraps the browser's `addEventListener`, `setInterval`, `setTimeout`, `requestAnimationFrame` and `ResizeObserver`, destroys half the charts in the middle of a touch long-press, and checks that the host element is empty right after `destroy()`. *Changed after review:* the harness did not count one-shot timeouts or check the host, and the wording claimed more than it measured; it now says "zero tracked resources". The chart cannot release what its host created (a socket, the demo's settlement timer), so the README's host example returns one cleanup function that stops both.

**D16. No flicker, no layout jumps.**
Resize draws synchronously inside the ResizeObserver callback (no blank frame). The price axis width only grows while one series is shown, so a new digit never shifts the plot during a session (a timeframe or symbol switch may resize it once). Inserts and prepends shift the view by the inserted count, so the bars under your eyes do not move. Zoom anchors under the cursor once you have panned into history; while following live data it anchors the newest bar so it never slides off.

**D17. rAF dirty flags and a 1-second overlay-only ticker.**
Rejected redrawing on every tick: at about 1 tick per second it hardly matters, but a burst (reconnect replay, duplicate storm) would trigger one full draw per event. Ticks mark dirty; one frame draws everything pending. The 1 s ticker only redraws the overlay (badge age, bar-close countdown). The demo shows "Redraws / s" so you can see an idle chart drawing about once a second.

**D18. Below 2.5 px per bar: one high–low line per device-pixel column.**
This is the canvas analogue of Highcharts' `dataGrouping`. Zoomed fully out over 150k loaded bars (about 3,000 in view), a tick plus frame build costs 1.9 ms of CPU.

**D19. Indicators are recomputed in full (O(n)) and cached by series version.**
Considered incremental EMA: correct only for appends. Late merges and heals rewrite the middle of the series, after which incremental state is wrong. A full recompute is a single pass over a typed array and stays inside the frame budget above, so correctness wins.

**D20. Context-preserving timeframe switch: the centred moment stays centred while it is inside loaded history.** The alternative (jump to live) loses the spot you were studying. While following live data, the switch stays live. If the target timeframe has not loaded that far back, the view goes to the oldest loaded bar rather than waiting for paging.

**D21. Narrow plots (phones, small embeds) use a compact legend and move the status badge to the bottom-left; the X-ray card is not drawn below 270 × 190 px.** *Changed after a phone test:* the first limit (360 × 220) hid the card on every phone; on narrow plots it is now centred on the far side of the finger. Found when testing at 390 px, where the legend ran under the badge and the card covered the candles.

**D22. Bug found by a test: max drawdown compared a bar's high with the same bar's low.** That assumes the high came first, which a candle cannot tell you. *Completed after review:* the high and low are now also compared with the bar's own close, which is known to come after both (a bar 100/150/100/100 proves a 33% fall; we used to report 0). The card labels the numbers "at least". Volatility uses only returns between adjacent bars, so a hole or a closure is not counted as one interval.

## Scope

**D23. Built:** candles, hollow candles and line, EMA/SMA, crosshair, pan, zoom, pinch, axis scaling, keyboard, timeframes 1m–1D, infinite history, Bar X-ray, Measure, the integrity layer, settlement, reconnect with backfill, chaos lab, lifecycle harness, script-tag embed, `describe()`.
**Rejected for this build:** drawing tools, an indicator catalogue, multi-pane layouts, order entry, AI predictions, framework wrappers, a navigator strip (vertical space on mobile; wheel and pinch do the job), WebWorkers (frame build is about 1 ms; a worker adds message copying and complexity for no visible gain at this scale).

## Data protection

**D24. The key stays on the server; the browser sees only our `/api` and `/ws`.** The server also enforces budgets and caps (README, "Data hygiene"). We do not claim the browser can hide data from its own user: anything drawn can be copied. Real protection is server-side (entitlements, signed short-lived URLs, aggregation, delay, watermarking), and is listed as deployment work.

## After the pre-freeze review

**D25. Tried: Bar X-ray drew the open plus each minute's close and called the first extreme of that line "High first" or "Low first". Rejected: it ignored the wicks.** The review built a candle whose high (120) was in minute 0 and low (80) in minute 2, and the card said "Low first". It also printed second offsets for received prices, which are arrival order, not trade time (D9). Now: the order is read from the minute bars' own highs and lows, and only claimed when every minute is present, the minutes agree with the candle, and the high and low fall in different minutes; otherwise the card says "order unknown" and why ("high and low in the same minute", "3 of 5 minutes loaded"). Received prices are labelled as a sample and get no exact offsets. The card no longer says "decides stop vs target": that is a use, not something the card proves. Complete minute bars are preferred over a partial sample of live prices.

**D26. A history response no longer erases newer live prices.** Found by the review: with a slow first REST response, a live price for 10:01 was wiped when the 10:00-ending page arrived, and the 5m → 1m switch did the same through the background minute fetch. Replacing the series was fine; doing it on a series that had moved on was not. `BarSeries.load` now keeps live bars newer than the page and widens the page's last bar with a live one at the same time. Also: the page's last bar counts as still forming only if its bucket has not been closed for more than a minute, and corrections are dropped once the bar on screen matches the live values again.

**D27. An empty history answer backs off like a failure.** The review counted 33 requests in half a second when the source answered "200, no bars". The same 1 s → 30 s backoff now applies.

**D28. Auto-heal governs every path, and repair jobs belong to a symbol.** The review switched auto-heal off after a repair had been scheduled and watched the gap heal anyway; reconnect backfill ignored the switch too; and a retry scheduled for BTC fired after a switch to ETH and requested BTC's interval. Now the switch is read when the answer arrives (gap repair, reconnect backfill and settlement alike), held gaps are re-run when it is switched back on, and every job carries its symbol and is dropped if the chart moved on. A failed background minute fetch (for X-ray) is retried instead of silently leaving X-ray empty, which we found while re-testing.

**D29. The demo server survives malformed input.** Found by reading the review's notes: a path such as `/%E0%A4%A` threw inside the async handler, and a WebSocket message of `null` threw on property access; either could take down the single process that serves every page. Both are now guarded, dates and timeframes are validated (own-key check), file paths are checked by relative containment, WebSocket messages are capped at 4 KB, the visitor address is trusted only from the local tunnel, and provider subscription failures are relayed to the client so a rejected symbol shows on the badge instead of "LIVE".

**D30. Hollow candles added; footprint, volume candles and Heikin-Ashi rejected.** Hollow candles carry two facts per bar at no extra width (colour: did the close rise from the previous close; fill: did the bar close below its open) and cost about 30 lines in the frame builder. Footprint charts need traded volume per price level and aggressor side, which a sampled ~1/s price stream does not have; drawing one would be invention. Volume candles need volume (absent for crypto in this plan) and variable widths that break the logical-index axis. Heikin-Ashi replaces real prices with smoothed ones, which works against a chart whose point is showing what really traded.

**D31. `describe()` and AGENTS.md: the chart is readable by agents.** Considered an agent "chat with your chart" feature: it needs a model, a key and a network call, and would be a demo of someone else's product. Instead the engine describes its own view as JSON (summaries and caveats, never the series), which any assistant or test can consume, and the demo has a "Copy view for AI" button. AGENTS.md gives coding agents the commands, the five-call embed and the invariants they must not break.

**D32. What we took from the review, and what we did not.** Accepted and fixed, with regression tests for the engine-level ones (`test/review.test.ts`): X-ray order (F01), history erasing live data (F03), drawdown and volatility (F05), auto-heal and job ownership (F06), the rejected-source badge (F07), price scale across symbols (F08), the empty-history loop (F09), the gap rule (F12), stale corrections and closed pages (F13), the measure button and M key disagreeing (F15), crosshair index after resize and `barSpacing` via `setOptions` (F16), duplicate axis labels on flat data (F17), the bar cap on every path (F18), API boundaries (F19: `getRangeStats` outside the data, non-finite `pushBar`, millisecond dates before 2001 read as seconds). Accepted as wording: competitor claims (F14), evidence labels (F23), tie and replay rules (F04), harness scope (F10), host versus chart lifetime (F11), embed scope (F22). Not changed: the sequencer's identity and ordering rules (F04 logic), because changing them minutes before a live demo risks more than the documented edge case costs; zoom anchoring while following live (F16), which is intentional; history paging across a distant timeframe switch (F16); the server's listen address (F20), since the tunnel connects over localhost and a change on stage is riskier than the header fix. Server changes were applied by restarting only the server process, so the public tunnel address did not change.

**D33. Every panel has a job.** The side panel was reworked so each card answers a question a judge or trader would ask. "Try this" is a 30-second tour. "Live feed" shows that the stream is real (updates per minute, last price age). "Data integrity" keeps the counters that change the picture (gaps on screen, healed, settled, corrected) and drops "Bars repaired" and "Gap bars inserted", which were almost always 0. "Activity" is new: a timestamped log of gaps, heals, settlements, reconnects and injected faults, because toasts disappear before anyone reads them. "Performance" replaced "Frames drawn" (a number with no reference point) with "Redraws / s". The top bar gained a clock with the UTC offset that switches the chart between local time and UTC, so bar times can be checked against the provider's UTC stamps.

**D34. A second review, after the first fixes.** It found that our own repairs had edges: a late background fetch could move a panned view and drop a healed bar; the X-ray could claim an order from live-built minutes; a failed history page on one timeframe could block its retry; an old repair could land after switching A → B → A. Fixed: reloads keep the view and keep newer healed rows; "proven" now needs official, correctly aligned minute bars, and a late price withdraws the arrival-order claim; repair jobs carry a generation number; reconnect backfill is aligned to closed buckets; session-market closures no longer raise gap events. Tests: `test/review2.test.ts`. Not changed: the once-a-minute settlement only rechecks recent bars.

**D35. Tried: the desktop layout squeezed onto a phone (chart on top, a strip of panel under it). Rejected after testing on a real phone:** the chart captured every swipe, so the panel could not be reached. Now it is an app shell: the chart gets the whole screen, and Guide, Live, Lab and Agent are five equal bottom tabs that split the screen half and half, so you can break the feed and watch the chart at once. Refresh reloads bars and resets zoom. A phone that wakes up reconnects and backfills by itself.

**D36. The agent view is a screen, not only an API.** An "Agent view" tab shows the `describe()` JSON live, so a person can check what an assistant would be told; `llms.txt` lists the URL parameters and stable control ids.

**D37. Show the evidence, not only the verdict.** Under the X-ray graph each expected minute (up to 15) is a labelled cell: official, provisional or missing. H and L are highlighted only when the proof rule already establishes the order, so the strip can never claim more than the verdict. The same cells are in `describe().hover.evidence`.

**D38. One tool at a time, opened on purpose.** On a phone, a measurement and the X-ray card could stack, and on desktop the card followed every mouse move. The demo now has the X-ray off until chosen from ☰ Tools or the guide; it opens for the candle that is clicked or tapped (`xray: 'click'`), and choosing a tool clears the other. Hover (`xray: true`) stays the library default.
