# Live demo run-of-show (about 5 minutes, no slides)

## Before the call (T−15 min)

1. **Two chart tabs**, both BTC/USD 1m, desktop size.
   - **Tab A (main):** the public URL. Keep Auto-heal **on**.
   - **Tab B (gap view):** the public URL again. Untick **Auto-heal**, click **Drop 2½ min**, and do nothing else in this tab. About 3 minutes later prices resume and a seam "1 missing" or "2 missing" appears. Hover it once to check the times. Leave this tab alone until 2:20. (If the browser throttles background tabs, put the two windows side by side.)
2. **Tab C:** `harness.html?n=60` (let it finish once: PASS). **Tab D:** `embed.html`.
3. **Fallback tab:** `http://localhost:8787/` already open. Laptop plugged in, sleep off.
4. In Tab A, glance at Data integrity and Activity so you know the starting numbers. Do not promise exact counts on stage: real prices, real repeats and real timing move them.

## 0:00 Open with the claim (20 s)
"Tickframe is a charting engine we wrote from scratch: about 25 KB gzip, no dependencies, no framework. Its job is to stay correct when the feed is not. Everything here is live Twelve Data through our own proxy; the API key never leaves the server."

## 0:20 The basics, fast (40 s), Tab A
- Drag left into history, then wheel-zoom: "the bar under the cursor stays put." Press **End** to return to live.
- Click **1h**, then **5m**: "the moment in the middle stays in the middle."
- Point at the badge ("LIVE · 0.4s") and the countdown under the price tag. Click the **clock**: the axis switches to UTC, the provider's clock. Click again for local.
- Click **Candles** → **Hollow**: "two facts per candle: colour is close against the previous close, fill is close against the open." Click on to Line and back to Candles.

## 1:00 Workflow 1: what a move cost to hold (40 s)
**Measure**, drag across a continuous move.
"Change, plus what the bars *prove* you sat through: drawdown and run-up are lower bounds, because inside one bar we only know open, then high and low, then close. Realized volatility, and an efficiency ratio that tells a trend from chop. In TradingView the range tool gives change and bars; the risk needs a script."

## 1:40 Bar X-ray (30 s), still on 5m
Hover a completed candle that has a long wick.
"Read from Twelve Data's one-minute bars: here the high was in 15:50 and the low in 15:54, so high first. When both extremes fall in the same minute the card says *order unknown* instead of guessing." Say only what the card says.

## 2:10 Agents (10 s)
Click **Copy view for AI**: "The chart describes itself as JSON for an assistant or a test: summaries and caveats, never the raw series. It's `chart.describe()`."

## 2:20 Workflow 2: can I trust this candle? (60 s), switch to Tab B
- Point at the seam: "These minutes never reached us. We don't draw a flat bar; we show the hole with its times."
- Tick **Auto-heal**: "Now we ask Twelve Data for the official bars." When they arrive, the seam goes and the restored bars get a thin mark at the bottom; Activity shows "Gap healed". If the provider has not published them yet, say so: "it retries for a minute, and if the bars never come the gap stays."
- Point at an **amber dot** if one is visible (hover: `SETTLED H a→b`): "every minute we replace closed live candles with the official bar, and show where the live one was wrong."

## 3:20 Break it on purpose (40 s), back to Tab A, 1m
- **Duplicate burst**: "Duplicates dropped" climbs; candles unchanged.
- **Out-of-order**: five frames held until the minute closes, then delivered reversed. Talk while it runs; afterwards "Out-of-order merged" shows them.
- **Kill socket**: the badge shows reconnecting, then LIVE; Activity logs the reconnect and the outage backfill. Claim a restored bar only if Activity says one was restored.

## 4:00 Engineering proof (40 s)
- Tab C, **Run again**: "60 mount-to-destroy cycles, half of them destroyed mid long-press. It wraps the browser's own listeners, timers, animation frames and observers: zero tracked resources left, and the host element is empty."
- Tab D: "One script tag, same API, nothing on window."
- "The core compiles with no DOM types; 56 tests run it headless in Node. A Flutter port reimplements the 230-line Canvas interpreter: the mapping is in docs/PORTING.md."

## 4:40 Close (20 s)
"We picked two workflows and built them on a solid core instead of a widget catalogue. Footprints and volume candles need data this feed doesn't have, so we left them out rather than fake them. An independent review found real bugs two hours before the freeze; DECISIONS.md lists what we fixed, what we didn't, and why."

## If something fails
- **Public URL down, PC online:** share `http://localhost:8787/` on screen; tell the organisers the tunnel dropped.
- **Provider quiet:** the badge says "quiet Ns". Show history, Measure, X-ray, the harness and the embed; explain the badge.
- **Gap never heals in Tab B:** show the pending state; that is the honest-gap behaviour.

## Likely questions, one-line answers
- **Why Canvas, not SVG or WebGL?** SVG needs DOM nodes or giant paths for dense series; our frame build is 1–2 ms of CPU at 50k–150k bars, so the GPU isn't our bottleneck, and text is painful in WebGL. Canvas 2D is also closest to Flutter's Canvas.
- **How do you handle out-of-order?** By event time: each bar keeps its first and last tick time, late ticks insert in place, authoritative bars ignore ticks. Ties: first arrival keeps the open, last takes the close.
- **A repeated price inside the same minute stamp?** Without a provider id it's indistinguishable from a replay, so we drop it; the close can lag by one price until settlement replaces the bar within a minute. It's in the README.
- **What if Twelve Data never publishes the missing bar?** It retries at 4, 10, 20, 40 and 60 s, then leaves the gap visible and says so.
- **Can you protect data client-side?** No, and we say so. Key server-side, budgets and caps, no raw series in globals or the DOM; real protection is entitlements, signed URLs and watermarking on the server.
- **Memory over a long session?** `maxBars` caps each timeframe on every ingestion path (default 50k), the tick tape holds 100k prices, the dedupe window 4,096 keys.
