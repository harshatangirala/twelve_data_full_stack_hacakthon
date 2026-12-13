# Live demo run-of-show (about 5 minutes, no slides)

Before you start: the server is running, the public URL is open in one tab, and `harness.html` is open in a second tab. Use BTC/USD on 1m (crypto streams on weekends). Keep the side panel open.

## 0:00 Open with the claim (15 s)
"Tickframe is a charting engine we wrote from scratch: 22 KB gzip, zero dependencies. Its job is to stay correct when the feed is not. Everything you see is live Twelve Data, and the API key never leaves our server."

## 0:15 The basics, fast (45 s)
- Drag to pan, scroll to zoom: the zoom stays under the cursor. Drag the price axis to scale it; double-click to reset.
- Press 1–7, or click 1m → 1h → 5m: **the moment in the centre stays in the centre** (context-preserving switch).
- Pan far left: older history pages in, and the screen does not jump.
- Point at the badge: "LIVE · 0.4s", plus the bar-close countdown under the price label.

## 1:00 Wow 1: Bar X-ray (45 s)
Switch to **5m** and hover a big candle.
"A candle hides whether the high or the low came first, and that decides whether your stop or your target hit. TradingView only answers it inside its strategy tester. Here it's on hover: the path inside the bar from 1-minute data, *High first ▲ at +01:00, low at +03:00*."

## 1:45 Wow 2: Instant Measure (40 s)
Click **Measure** and drag across a move.
"Not just the % change. The max drawdown you would have sat through, the run-up, the annualized realized volatility, and an efficiency ratio that tells a trend from chop."

## 2:25 Wow 3: Break the feed on purpose (90 s)
Chaos lab, in this order:
1. **Duplicate burst.** "Duplicates dropped" climbs and the candles do not change. *"About half of Twelve Data's frames repeat an earlier one exactly anyway; we measured 89 of 168."*
2. **Kill socket.** The badge turns amber, "reconnecting · attempt 1", then LIVE again. A toast says the outage was backfilled from REST; the Reconnects counter is 1.
3. **Out-of-order.** Five frames are held until the minute closes, then delivered reversed. "Out-of-order" and "Late merged" go up. *"Every bar keeps its first and last tick time, so arrival order cannot change the OHLC. We shuffle ticks 300 times in a test to prove it."*
4. **Drop 2½ min** (start it at 0:00 with **Auto-heal unticked**, so it has finished by now). When prices resume, a seam appears with "N missing"; hover it for the explanation. *"We never draw a flat bar for data we didn't receive."* Then tick **Auto-heal**: the gap is fetched from REST and the restored bars get a small provenance mark.

## 3:55 Settlement (20 s)
Point at "Bars settled / Live bars corrected", then hover a bar with a small amber dot above it: the X-ray card ends with `SETTLED  C 48,201.30→48,203.10`. "Live candles are provisional, because the stream is sampled. Once a minute we replace closed bars with Twelve Data's official aggregate, and we show you exactly where the live candle was wrong."

## 4:15 Engineering proof (35 s)
- Switch to the `harness.html` tab and press **Run again**: "60 mount, feed, drag, zoom, resize, switch-timeframe, destroy cycles. It wraps the browser's own addEventListener, timers, animation frames and ResizeObserver: zero survive."
- `embed.html`: "One script tag, about 20 lines, the same API. It works in a WebView too."
- "The core compiles with no DOM types at all, so it ports to Flutter as a CustomPainter. The mapping is in docs/PORTING.md."

## 4:50 Close (10 s)
"Focused, not broad: no drawing-tool zoo, no indicator catalogue. Everything we tried and rejected is in docs/DECISIONS.md."

## Likely questions, one-line answers
- **Why Canvas, not SVG or WebGL?** SVG means a DOM node per bar and raw data in the DOM. WebGL is not the bottleneck: 0.6 ms per tick and frame with 50k bars, and text is painful in it. Canvas 2D also maps 1:1 to Flutter's Canvas.
- **How do you handle out-of-order?** Rules R1–R8 in the README: order-independent merge, in-place insert into gaps, stale outside the window, authoritative history wins.
- **What if Twelve Data never publishes the missing bar?** It retries at 4, 10, 20, 40 and 60 s, then leaves the gap visible and says so. We never guess.
- **Can you protect data client-side?** No, and we say so. Anything drawn can be copied. We keep the key server-side, cap and rate-limit requests, and keep raw series out of globals and the DOM. Real protection is entitlements, signed URLs and watermarking on the server.
- **Memory over a long session?** `maxBars` caps each timeframe (default 50k), the tick tape holds 100k ticks, the dedupe window is 4,096 events, and the view stays anchored when old bars are trimmed.
