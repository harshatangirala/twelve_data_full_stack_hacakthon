# Live demo run-of-show (about 5 minutes, no slides)

## Before the call (T−15 min)

1. **Tab A (main):** the public URL, desktop size, BTC/USD 1m, Auto-heal **on** (Chaos lab tab).
2. **Tab B (gap view):** the public URL again. Chaos lab tab: untick **Auto-heal**, click **Drop 2½ min**, then leave it. About 3 minutes later prices resume and a seam "2 missing" appears. If the browser throttles background tabs, put the two windows side by side.
3. **Tab C:** `harness.html?n=60` (let it finish once: PASS). **Tab D:** `embed.html`.
4. **Phone:** the public URL open on the Chart tab.
5. **Fallback:** `http://localhost:8787/`. Laptop plugged in, lid open.
6. Click **⟳ Refresh** in Tab A just before you start. Do not promise exact counts on stage.

## 0:00 The claim (20 s)
"Tickframe is a charting engine we wrote from scratch: about 26 KB gzip, no dependencies, no framework. Its job is to stay correct when the feed is not. This is live Twelve Data through our own proxy; the API key never leaves the server."

## 0:20 Basics (40 s), Tab A
- Drag the candles **to the right** to go back in time, then wheel-zoom: "the bar under the cursor stays put."
- Press **⟳ Refresh**: "one press: bars reloaded, zoom and scale reset."
- Point at the badge ("LIVE · 0.4s") and the countdown. Click the **clock**: the axis switches to UTC.

## 1:00 Measure: what a move cost to hold (40 s)
Guide tab → **Measure a move**, drag across a continuous move.
"Change, plus what the bars prove you sat through: drawdown and run-up are lower bounds, because inside one bar we only know open, then high and low, then close. Volatility, and an efficiency ratio that tells a trend from chop. One drag." Say the number with its caveat: "drawdown of **at least** 1.83%".

## 1:40 Bar X-ray (30 s)
Guide tab → **Look inside a candle** (opens 5m). Click or tap a completed candle with a long wick; the card stays put until ✕.
Read exactly what the card says ("Low first ▼ · H in 13:18 · L in 13:16"). Point at the strip: "five minutes, all official: the low was in one minute and the high in a later one. When the minutes can't settle it, it says *order unknown* and why, and marks nothing."

## 2:10 Can I trust this candle? (60 s), Tab B
- Point at the seam: "These minutes never reached us. We don't draw a flat bar; we show the hole."
- Tick **Auto-heal**: "Now we ask Twelve Data for the official bars." The seam closes, restored bars get a thin blue mark, Activity says "Gap healed". If the provider hasn't published them, say "it retries, and if they never come the gap stays."
- Amber dot, if visible: open that candle with Look inside for before → after.

## 3:10 Break it on purpose (30 s), Tab A, Chaos lab
**Duplicate burst** (candles unchanged), **Kill socket** (badge reconnects, Activity logs it). **Out-of-order** only if there is time: the late prices arrive when the minute closes.

## 3:40 People and agents (30 s)
**Agent view** tab: "This is what an assistant or a test reads: the same view as JSON with its caveats, never the raw series. It's `chart.describe()`, and the demo is driven by URL and stable ids, see llms.txt."

## 4:10 Phone and engineering proof (40 s)
- Show the phone: tabs, pinch, ☰ Tools, tap a candle with Look inside. "Lock it and come back: it reconnects and backfills."
- Tab C, **Run again**: "60 mount-to-destroy cycles: zero tracked resources left." Tab D: "One script tag."
- "The core compiles with no DOM types; 69 tests run it headless."

## 4:50 Close (10 s)
"Two workflows on a solid core instead of a widget catalogue. Two independent AI reviews found real bugs; DECISIONS.md says what we fixed and what we didn't."

## If something fails
- **Public URL down:** show `http://localhost:8787/` and say the tunnel dropped.
- **Provider quiet:** the badge says "quiet Ns". Show history, Measure, X-ray, harness, embed.
- **Gap never heals:** that is the honest-gap behaviour; say so.

## Likely questions
- **Why Canvas?** SVG needs DOM nodes or huge paths for dense series; our frame build is 1–2 ms of CPU at 50k–150k bars; Canvas 2D maps closely to Flutter's Canvas.
- **Out-of-order?** By event time: each bar keeps its first and last tick time; late ticks insert in place; official bars ignore ticks.
- **Same price twice in one stamp?** Without a provider id it looks like a replay, so we drop it; settlement replaces the bar within about a minute.
- **Missing bar never published?** Retries, then stays a visible gap.
- **Protect data client-side?** You can't; we say so. Key server-side, budgets and caps.
- **Long sessions?** `maxBars` caps every ingestion path; tick tape 100k; dedupe window 4,096.
- **Flutter?** The core has no DOM types; a port rewrites the Canvas interpreter, input and scheduling (docs/PORTING.md). No port is built.
