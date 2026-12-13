# Tickframe | Judge review before the freeze

**Would I award first place today? No. I would shortlist it.** The strongest live moment is watching the chart acknowledge a hole, restore real bars and disclose when a sampled candle was wrong. The portable engine is credible. The flagship hover card can confidently reverse the order of the high and low. That costs more trust than any extra widget can earn.

## Three biggest risks

1. **Wrong analytical answer.** X-ray says “Low first” on a candle whose high demonstrably came first. Live seconds are synthetic. Instant Measure can show zero drawdown for a known 33% fall. Lead with reconciliation and label sample limits.
2. **The demo sequence conflicts with itself.** Drop suppresses the very prices needed for the other controls. At 2:25 the drop is still running. A quick Kill restored zero bars in my run. Use two independent views and show the before/after timestamps.
3. **Valid prices can vanish.** Initial history and the background minute fetch can overwrite a newer tick. The deduper can then prevent its return. This directly hits the first line of the brief.

| Judging area | My score / 10 | What earned or cost points |
|---|---:|---|
| Live feed, scales and edge cases | 6.5 | Real restorations, good ordinary navigation. Race, timestamp ties and inconsistent gap reporting. |
| API, integration and cleanup | 8 | Usable ESM, IIFE and declarations. Strong chart teardown. Host lifetime and harness claims need limits. |
| Architecture and portability | 9 | Browser-free engine, typed data and explicit draw commands. Some view calculation mutates state. No native port demonstrated or required. |
| Product judgment, UX and useful original features | 7 | Integrity plus selection statistics are compelling. False certainty on X-ray and hidden mobile detail weaken the pitch. |
| Decision-making | 6.5 | Specific trade-offs, credible iteration. Several competitor, benchmark and test claims fail scrutiny. |
| Data hygiene | 7 | Canvas, viewport-bounded drawing and server-side credentials. Global access paths in examples and unverified proxy trust. |

**44/60, about 73% with equal weighting.** My rubric only. No official weights or competitor placements were supplied. I used the full task pasted earlier in this conversation. The later Slack placeholder contained no additional text. The builder’s checklist is evidence to audit.

**If there are only 30 minutes left**, spend 5 changing the spoken run, 8 on the X-ray wording including the actual card, 4 resetting the price scale, 5 correcting comparison and harness claims, and 8 retesting the exact stage path. With another 40 minutes, fix the history race first and run the two regressions below. Avoid a last-minute change to trade identity or timestamp ordering without tests. Freeze at **20:42 IST**, demo at **21:15 IST**. Preserve the working deployment.

## Findings in order of impact

CONFIRMED means I observed the result in a live or isolated run, or verified a specific claim against the shipped files and a cited primary source. SUSPECTED means the consequence depends on conditions I did not exercise. Times below are estimates for the smallest useful change. Browser fixtures used the shipped files with intercepted history and socket traffic. No failure injection hit the production server.

### F01 · breaks the demo · CONFIRMED · X-ray can reverse the truth

`src/core/model.ts:576–602`, `src/core/frame.ts:490–555`, `src/feed/sequencer.ts:16–28`, `README.md:35`, `docs/DEMO.md:16`

**Reproduce** with one 5m candle at 10:00 UTC, OHLC 100/120/80/101. Load these five 1m rows on the same instrument, then inspect the 5m candle with no tick tape.

| Minute | Open | High | Low | Close |
|---|---:|---:|---:|---:|
| 00 | 100 | 120 | 99 | 102 |
| 01 | 102 | 103 | 100 | 103 |
| 02 | 103 | 108 | 80 | 101 |
| 03 | 101 | 105 | 100 | 105 |
| 04 | 105 | 106 | 100 | 101 |

I got **Low first ▼, H +04:00, L +00:00**. High 120 was in minute 00, low 80 in minute 02. The card orders the first open and five closes, ignoring the wicks. It then uses the full candle range behind those markers. Even correct extreme order cannot establish arbitrary threshold crossing order.

Feed two prices with the same 10:00 stamp received at +45s and +47s. They plot at **+00s and +02s**, with no partial flag. Two samples take precedence over a fuller 1m history. Offsets reflect elapsed receipt time since the first observation. They cannot establish exchange seconds. Two scattered minute rows also qualify for a path.

**Smallest fix, 8 min.** Label the line “sampled path”, name the source, omit exact extreme order, offsets and stop/target language in the UI and pitch. If keeping an order claim later, require complete matching sub-bars, use their highs/lows, and show “unknown” for ambiguous buckets or partial coverage. Never label receipt times as trade times.

### F02 · breaks the demo · CONFIRMED · The scripted Chaos sequence cannot prove its claims

`docs/DEMO.md:22–30`, `src/feed/chaos.ts:66–100,105–124`, `demo/main.ts:67–72,222–242`, `src/core/frame.ts:503–511,643–647`

**Reproduce** by starting Drop on 1m at 0:00, switching to 5m as directed and doing the 2:25 sequence. Only 145 of 150 seconds have elapsed. Drop discards prices before the duplicate and hold logic. Replayed frames may still lift the duplicate count. A 150s loss generally creates no missing 5m bucket. A normal Kill can reconcile a hole before it is shown. Reconnect uses the danger color, and the first toast announces an attempt. A correction dot can change O/H/L, with at most two differences on the card. A close correction is never guaranteed.

**Smallest fix, 5 min.** Use the run at the end of this review. Separate the 1m drop from the active controls, allow a new tick, count bars before and after, never promise an exact color, count, timing or corrected field.

### F03 · breaks the demo · CONFIRMED · A late history response deletes live data

`demo/main.ts:27–42,52–74`, `demo/embed.html:30–46`, `src/core/model.ts:226–238`, `src/core/instrument.ts:101–105,189–196`

**Reproduce** with the bundled app and delayed first REST response. Send a 10:01 UTC tick at 551. Release 600 bars ending at 10:00 close 101. I watched the latest value roll back to 101. Resending the same event leaves it missing because the identity is still remembered. Separately load history first, send a 10:01 tick at 321, click 5m, let its 5,000-row minute prefetch finish at 10:00, then click 1m. The 321 candle was gone. Both are valid delivery orders. An initial replacement is legitimate API behavior. The host is using it on a series that has already moved on.

**Smallest fix, 25–35 min.** Buffer initial ticks before first ingestion, install history, drain once. Guard responses and failures by symbol, timeframe and request generation. Extend an existing minute series by prepending older rows and reconciling closed overlaps. Avoid replacing it for X-ray. Test both delivery orders and a rapid switch back.

### F04 · judge will notice · CONFIRMED · Repeats and tied timestamps defeat the universal OHLC claim

`src/feed/feed-client.ts:228–238`, `src/feed/sequencer.ts:16–27`, `src/core/instrument.ts:180–230,234–262`, `test/ingest.test.ts:46–74`, `README.md:135–142`

- Send prices 100 → 101 → 100 with the same raw minute stamp and no volume or unique provider ID. The last 100 is discarded, leaving close 101. A replay and a real return to 100 can look identical. A custom parser’s per-trade volume also drops out of the sequencer’s default identity.
- Feed two distinct prices with identical event time in opposite orders directly. The first arrival wins the open and the last wins the close. Send 100 at t, 103 at t+1 minute, then 95 at raw t. The previous minute closes at 95 because equality passes the close comparison. An earlier minute can also change the open of a live higher-timeframe bar.
- A tick against an authoritative bar leaves OHLC alone, yet can still count as applied and enter the X-ray tape. “Applied” is an accepted event, not a guarantee of a changed candle. Late merges are counted per series.

**Why it matters.** A judge can refute “any arrival order” with two events. The 300 shuffles cover distinct event times in a seeded window. They establish a useful narrower property.

**Smallest fix, 5 min for claims, 20–30 min for logic and tests.** State the tie rule, 4,096-key replay heuristic, provisional close and REST authority. Prefer unique IDs where available. Add a return-to-price case, tied timestamps, late raw stamps and an ignored historical tick. Avoid silently inventing an ordering guarantee.

### F05 · judge will notice · CONFIRMED · Instant Measure understates known risk

`src/core/range-stats.ts:47–99`, `src/core/frame.ts:608–615`, `docs/DECISIONS.md:72`, `docs/DEMO.md:20`

**Reproduce** with one bar O/H/L/C 100/150/100/100. Drawdown returns 0. The high necessarily preceded the close, so a fall of at least 33.33% is known. Skipping high versus low within the bar is reasonable. Skipping high versus close discards known order. Run-up has the symmetric omission. For closes 100, 110, 100 at minute indices [0,1,2] and [0,1,50], annualized volatility was the same (~97.72 as a ratio). It assumes equally spaced returns and a continuous 365-day year across holes. Efficiency starts at the selection open.

**Smallest fix, 10–15 min.** Compare each high/low to its own close as well as later bars. Label the results as conservative bounds. Suppress annualized volatility on irregular spacing or explicitly disclose its assumptions. Use a continuous BTC range on stage.


### F06 · judge will notice · CONFIRMED · Auto-heal off has exceptions and retries lose their owner

`demo/main.ts:80–153,175–181`, `docs/DECISIONS.md:38–42`, `docs/DEMO.md:43`

**Reproduce** by turning the checkbox off after a gap has already scheduled a repair. A real 10:06 UTC gap healed while off. Reconnect also inserted a missing bar while off. The checkbox blocks new gap jobs and settlement inserts. Pending jobs and reconnect ignore it. Queue a BTC gap while off, switch to ETH, then recheck. My intercepted log showed the BTC interval requested against ETH. The queue stores no symbol. A successful incomplete response can trigger delays of 4, 10, 20, 40 and 60s. An HTTP failure only produces a toast. The retry counts missing timestamps in the response, so it can ignore a repair already made by another path.

**Why it matters.** A staged seam can disappear during narration, and “healed” is a cumulative count spanning timeframes.

**Smallest fix, 12–18 min.** Bind jobs to a symbol generation, check the checkbox at insertion, retain deferred intervals and clear obsolete jobs on switch. Check outstanding holes against current bars. Label reconnect as a separate policy if intentionally exempt. Until then leave the drop tab untouched.

### F07 · judge will notice · CONFIRMED · The LIVE badge can mask a rejected or unavailable source

`server/server.ts:185–225,327–345`, `src/feed/feed-client.ts:217–241`, `demo/main.ts:62–72`, `src/core/frame.ts:623–647`, `README.md:37`

**Reproduce** in a browser fixture by opening the socket and returning a failed BTC/USD subscription. Client error became “rejected: BTC/USD”. Panel stayed “open”, badge “LIVE · no ticks yet”. The proxy acknowledges local subscriptions, answers heartbeats locally and forwards only messages containing a specific compact price substring. It discards upstream rejection/status. Continued proxy responses can keep the watchdog satisfied while prices have stopped. I did not interrupt the real upstream connection.

**Smallest fix, 10 min for UI, 20–30 min for end-to-end status.** Surface errors even on open sockets, say “connected · waiting” until the first price and “last price Ns ago” when quiet. Parse upstream events by field, relay acknowledgments and loss of service, reconcile on provider recovery. A local reconnect count proves browser-to-proxy recovery.

### F08 · breaks the demo · CONFIRMED · Manual price scaling can blank the next symbol

`src/core/model.ts:211–224,443–466`, `src/core/frame.ts:80–86`

**Reproduce** by dragging the price axis to enter manual mode, then switching BTC/USD to ETH/USD. In my browser fixture the axis remained around 104–128 while the loaded price was 1.01. Candles were offscreen. A judge sees a failed symbol change despite successful data delivery.

**Smallest fix, 4 min.** On symbol change reset price auto mode, manual range and last range, as appropriate for a different instrument. Double-click the price axis before switching during the demo.

### F09 · judge will notice · CONFIRMED · Empty initial history creates a request loop

`src/core/model.ts:226–238,365–399`, `src/dom/chart.ts:123–129,204–210`, `demo/main.ts:27–42`, `server/server.ts:112–115`

**Reproduce only with an intercepted response.** Return HTTP 200 with an empty bars array to the first request and supply no ticks. I counted 33 requests in 0.54 s locally. HTTP 502 instead gave two starts in a 3.8 s observation. Successful empty history clears loading and invalidates the view. The next render asks again. The server can translate “no data” into exactly this success shape. This can consume request allowance and starve a later legitimate chart.

**Smallest fix, 8–12 min.** Give the initial empty state a terminal or delayed retry path reset on user retry or symbol/timeframe change. Keep exhausted older pages separate. Scope errors to the current request.


### F10 · judge will notice · CONFIRMED · The harness can pass while retaining chart nodes

`demo/harness.ts:30–97,126–198`, `README.md:16`, `docs/DEMO.md:33`

**Reproduce** in an isolated browser tab. Use a pre-load callback to schedule one 60s timeout retaining each newly appended chart root. Run six cycles. The page said PASS with six live timeouts. This was a deliberate negative control. The unmodified chart showed no such leak in my independent run. The harness observes intervals, a listener registry, pending animation frames and ResizeObserver disconnects. It removes the parent before counting canvases. It waits two frames, never tracks one-shot timeouts, never mounts a real feed and never asserts heap release. Concurrent runs share counters. Default cycles are **50**.

**Smallest fix, 3 min for wording, 12–18 min for a stronger harness.** Say “zero tracked resources remaining”, use `/harness.html?n=60`, count pending timeouts, assert each host is empty immediately after destroy, disable overlapping runs and test destruction during a long press. Keep heap indicative.

### F11 · judge will notice · CONFIRMED · The chart and the demo have different lifetimes

`src/dom/chart.ts:403–425`, `demo/main.ts:47–74,106,128,144–153,216,250–283`, `demo/embed.html:39–49`

**Reproduce** in an isolated copy of the demo page with the debug handle. Destroy the chart, then deliver another fake price. Canvases disappear but the socket stays open and the HUD tick rate increases. The app owns the feed, Chaos, settlement loop, retries, UI subscriptions and requests. Destroying a chart cannot cancel independent resources created by its host. The standalone page normally relies on document disposal. This matters when a judge reuses the example in a view that unmounts. The smaller embed stops the feed on pagehide. It has no corresponding restore on persisted pageshow.

**Smallest fix, 10–15 min.** Show a single host cleanup function that stops feed, disposes Chaos, cancels host timers/listeners and pending fetches, then destroys the chart. Update the integration example. Avoid claiming a library leak from this result.

### F12 · judge will notice · CONFIRMED · Several holes are invisible or miscounted

`src/core/frame.ts:58–63,129–136`, `src/core/model.ts:269–277,605–609`, `docs/DECISIONS.md:13–14,25–26`

**Reproduce** with two BTC 1m bars 120 minutes apart. No seam. Load daily bars two to four days apart and there is no seam either. More than four days produces one, opposite D3. A short gap panned completely offscreen still yielded `gapsVisible = 1` with zero view gaps. An initial history hole does not emit the live append event. A late real tick can also fill a hole. The renderer, event and integrity API use different criteria. A 24/7 market cannot safely inherit a session-break guess.

**Smallest fix, 10–15 min.** Share a gap rule between rendering and the visible counter, use continuous trading for the crypto demo and neutral “intervals absent” elsewhere. Describe the automatic repair trigger as live skips. Do not promise every historical hole will self-heal.

### F13 · judge will notice · CONFIRMED · Settlement coverage is narrower than the pitch

`demo/main.ts:82–91,143–153`, `src/core/bar-series.ts:162–174`, `src/core/instrument.ts:101–105,125–169`, `src/core/frame.ts:495–511`

**Reproduce** by loading a closed history page with the default options. The last row remains forming. A delayed price of 500 changed its 100 close before settlement. Pass `formingLast: false` for a closed page and it is protected. Next, load 5m, return to 1m and settle that minute. A corrected 1m price of 123 left the inactive 5m bar at 115. Only the active timeframe and 1m get a six-row poll at second 20. Older provisional bars can age out of that window. Finally settle 100 to 125 and reload the original history. The correction entry survived and the card showed a bare “SETTLED” with no difference.

**Smallest fix, 10–20 min.** Determine forming status from the last bucket end, clear obsolete corrections on replacement, and describe polling as recent-bar reconciliation. Refresh recent provisional rows when reactivating a series. Only point at dots visible on the active chart.


### F14 · judge will notice · CONFIRMED · The competitor claims invite easy rebuttals

`README.md:31–38`, `docs/RESEARCH.md:9–22`, `docs/DECISIONS.md:20`, `docs/DEMO.md:16`

**Reproduce** by checking the linked APIs in the research audit below. TradingView supports on-chart lower-timeframe scripts. Lightweight Charts supports historical updates of existing points. Highcharts accepts a point in the middle. These claims are especially damaging because research and independent decisions are explicit judging criteria.

**Smallest fix, 5–10 min.** Demonstrate two concrete workflows. “See missing and corrected candles with their provenance” and “drag once for movement, risk estimates and efficiency”. Describe the interaction saved. Drop the exclusivity claims. Present X-ray as a third, sampled view.

### F15 · judge will notice · CONFIRMED · Mobile inspection loses the headline detail

`src/core/frame.ts:490–511`, `demo/index.html:43–51`, `src/dom/input.ts:293–295`, `demo/main.ts:204–210`

**Reproduce** by long-pressing a recent 5m candle at 390×844 with DPR 2. I saw crosshair and compact values, no X-ray or settlement details. Plot width was about 326 CSS px. Rotate to 844×390 and plot height was about 198. The hard cutoff is 360×220. On desktop, focus the chart, press M, then drag. I got a 29-bar measure while the toolbar button was still unselected. The button owns a second mode flag.

**Smallest fix, 3 min.** Qualify the help for compact views, say “long-press to inspect”, and use the toolbar on stage. If there is time, synchronize the measure button and expose one short line for compact settlement detail (10–15 min). Keep the full card on desktop.

### F16 · judge will notice · CONFIRMED · Zoom, time switches and fit have limits

`src/core/model.ts:190–198,326–362,417–439`, `src/core/time-scale.ts:15–16,65–68`, `src/core/frame.ts:369–386`, `docs/DEMO.md:9–11`

**Reproduce** at 1050×600 with 500 one-minute bars. Zoom by 1.5 at x=240 while following. My index under the pointer moved from 421 to 447. Panned into history, it stayed 429. Following intentionally anchors the newest bar. It also stays live across timeframes. Panned overlap preserved context. From a distant 1h view into only 600 cached minutes the centre moved by over 15,000 minutes. The requested centre is cleared before older history can arrive. With 5,000 bars, fit showed indices 3031–4999 because of the 0.5px floor. Changing spacing via `setOptions` from 9 to 24 left actual spacing 9. A stationary crosshair at x≈302 moved to 293 on append and 93 after a 200px shrink because its index stayed fixed.

**Smallest fix, 3 min for the pitch.** Pan before demonstrating pointer zoom. Say “stays live, or preserves the studied time within loaded history”. Describe fit as maximum zoom-out. Recompute mouse hover after resize and apply spacing changes consistently if editing (10 min). Avoid major paging changes now.


### F17 · judge will notice · CONFIRMED · Flat or fine prices can give identical axis labels

`src/core/price-scale.ts:40–45,66–100`, `src/core/frame.ts:71–104,205–213`

**Reproduce** with 200 flat OHLC bars at 1.00, 1050×600, automatic precision. All 12 distinct axis ticks formatted as **1.00**. Tight FX ranges can also repeat labels. Price samples determine precision while tick spacing is computed separately. Axis growth can shift the plot left when a wider value arrives. A width that only grows still changes.

**Smallest fix, 8 min.** Increase axis precision until adjacent ticks are distinct, including 2.5-based steps. Respect explicit user precision by thinning tick labels if needed. Test flat, FX and BTC inputs.

### F18 · judge will notice · CONFIRMED · The advertised memory ceiling is conditional

`src/core/model.ts:96–105,226–259,285–311`, `src/core/bar-series.ts:163–200`, `docs/DEMO.md:45`

**Reproduce** with `maxBars = 1000`. Load 1,100, prepend 200, backfill ten more. I got 1,310 rows until the next applied tick trimmed to 1,000. A quiet or historical chart can exceed the cap. Trimming logical length does not shrink allocated column capacity. The HUD shows the active series length, not all memory. This is a cap-policy defect, not proof of a permanent leak.

**Smallest fix, 3 min for accurate wording, 15–25 min for enforcement.** Say “trimmed on live updates”. For a hard limit, cap ingestion consistently and stop paging when a requested page would immediately be evicted. Keep the loaded anchor if it still exists.

### F19 · judge will notice · CONFIRMED · Three public input and range boundaries disagree

`src/dom/chart.ts:392–409`, `src/core/range-stats.ts:35–42,101–107`, `src/core/model.ts:290–300`, `src/core/bar-series.ts:227–248`, `src/core/timeframe.ts:31–34`

**Reproduce** in an API harness. Query entirely after the last bar. `getBars` returns [] but `getRangeStats` gives one bar because both indices get clamped. Its returned end is exclusive while the public input includes that timestamp. A round trip can add a bar. Send `pushBar` with a non-finite time to a valid series. It can put NaN in sorted storage. Load a valid millisecond history time for 1 Jan 2000, 946684800000. Normalization made it 946684800000000. The tick heuristic also applies to the explicitly millisecond Bar contract.

**Smallest fix, 12–20 min.** Reject non-intersecting ranges, define consistent endpoints, share finite validation with bar updates and make history units explicit. Keep heuristic conversion at the feed boundary.

### F20 · judge will notice · SUSPECTED · Per-IP protection depends on the deployment boundary

`server/server.ts:56–76,254–258,271–284,309–357`, `README.md:148–149`

**Review path.** Trace the IP used by the history budget to forwarded headers. There is no trusted-peer check, and listen has no explicit loopback host. If the origin can be reached through an untrusted path, client attribution is unreliable and the per-IP budget could be ineffective. **I did not establish a bypass through the public Cloudflare URL.** Cloudflare documents how it sets [visitor IP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/). I did not test spoofing, firewall reachability or rate exhaustion. The independent global cap still applies.

**Smallest fix, 10–15 min in a later deployment.** Restrict origin access to the local tunnel, trust a normalized provider header only from the trusted proxy, otherwise use the socket peer. Avoid trusting forwarded chains by default. Do not change the running listener on stage.

### F21 · judge will notice · SUSPECTED · Invalid requests could affect the single demo process

`server/server.ts:271–305,309–355`

**Review path.** Follow URL construction and decoding outside the history error handler, and the WS receive branch after JSON parsing. Decoding errors and unexpected message shapes lack a top-level guard. Dates lack finite bounds. The timeframe lookup needs an own-key check. The static handler serves from `site/`, normalizes paths and checks a string prefix. I found no demonstrated file escape. These are defensive source observations. I sent no malformed traffic.

**Smallest fix, 12–20 min.** Catch parse/decode errors, reject invalid types and unbounded dates, check path containment by relative segments, and set explicit message size and connection policies. Keep the current server running. The downside of a process failure is loss of all three pages.


### F22 · judge will notice · CONFIRMED · Embed scope and global access need precise wording

`demo/embed.html:23–49`, `server/server.ts:260–264,302`, `demo/main.ts:282–283`, `README.md:81,146`

**Reproduce** with the shipped embed and captured headers. A same-origin iframe rendered two canvases. A second origin got a Chromium error page, consistent with [SAMEORIGIN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Frame-Options). The IIFE itself can be mounted by a host. On the public embed `window.chart` was undefined but a subsequent classic script could call `chart.getBars()` and read 501 copies through the global lexical binding. The full demo exposes a handle if debug is requested. I found no raw price arrays serialized in DOM attributes or assigned directly as global data.

**Smallest fix, 5 min.** Wrap embed variables in a local function, restrict the debug handle to development, document same-origin framing and self-hosted scripts. Keep the framing protection. The WebView bridge remains a proposed integration.

### F23 · judge will notice · CONFIRMED · Evidence labels overstate what ran

`README.md:3,13–17,49–67,128`, `bench/frame.bench.ts:4–33`, `src/dom/chart.ts:129–146,308–312`, `docs/CHECKLIST.md:9–10,47`, `docs/DEMO.md:6,33,41`

**Reproduce** by comparing the three allowed command results below to the headline numbers, reading the benchmark and following the sample call sequence. “150k fully visible”, browser paint latency and proof of a GPU bottleneck are unsupported. The ES module example destroys the instance immediately, before the deferred request can run. A raw WebSocket delivers message data in `event.data`. The README uses an already-decoded event without showing the adapter. A judge copying it can get a blank chart.

**Smallest fix, 8–12 min.** Use the shipped embed as the runnable example. Put cleanup in unmount, parse feed data, pass response timeframes and handle failure. Quote loaded and visible counts separately and qualify the timings as headless CPU measurements. Use Node 24 for reproduction.

### F24 · breaks the demo · SUSPECTED · Quick Tunnel or home connectivity could disappear

`README.md:5–7`, `docs/DEMO.md:3`, `server/server.ts:357`

**Review path.** Compare the public link and local pages without interrupting either. All three public pages worked. Separate local HEAD checks on /, /harness.html and /embed.html returned 200. [Cloudflare describes Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) as temporary development links dependent on a running process. Reachability now cannot guarantee reachability at freeze or during judging.

**Smallest fix, 4 min.** Pre-open the local fallback, keep the PC awake and plugged in and preserve a clearly labelled backup recording if available. Follow the contingency sequence below. No restart.

## What actually happened in the browser

Tested 13 December 2026, local wall clock IST. Bar times below are **UTC**. Chromium 149.0.7827.55. I used the public demo lightly for live checks. All accelerated clocks, injected responses, boundary tests and negative controls were isolated from the network. No server or tunnel process was changed.

| Real feed operation | Observation | Safe conclusion |
|---|---|---|
| Start | 15:37:11, 1440×840 BTC/USD 1m. 600 historical bars, price socket active. Initial 10:06 hole resolved at 15:37:52 after retries despite unchecking after scheduling. | Establish the baseline counters before narration. |
| Drop 150s, run A | 144 prices suppressed. 10:07 → 10:09. Rechecked at 15:39:49. By 15:39:51, 10:08 present, healed 1 → 2. | One missing minute recovered. |
| Duplicate burst | Three recent frames available plus ten subsequent duplicates. Injected total rose by 13. During the first observation duplicate count rose 4 → 15, applied stayed 5. | Replay suppression works. Real repeats also contribute. |
| Quick Kill | 15:39:55 close, reopen by :56, range HTTP 200 at :57. Reconnects 1. Toast said 1.2s. Healed stayed 2. | Reconnect and a reconciliation request. Zero new restored bars observed. |
| Out-of-order | Trigger 15:39:59. Five held frames delivered by 15:41:04. Four out-of-order and four late merges. | The release clock starts once five have arrived. It waits for a minute boundary plus 1.5s. Counts vary. |
| **Drop 150s, run B** | Fresh session, off at 15:40:43. 143 prices suppressed. At 15:43:16, 10:10 → 10:13, 602 bars, healed 0. Recheck, range response then six-bar settlement at :20. **By :21 both 10:11 and 10:12 present**, 604 bars, healed 2. Toast credited settlement for one. | **Two missing intervals did recover.** Combined gap repair and settlement. The checkbox alone cannot be credited with both. |
| **Kill plus a longer outage** | Auto-heal off. Kill at 15:43:47, only my browser context offline for 149s. Online 15:46:16. Settlement at :20, WS reopen :23, range 200 :24. By :25 **10:14 present before next tick**, 605 bars, healed 2 → 3, outage toast +1. First 10:16 tick at :28 still left 10:15 absent. | Reconnect really restored a missing bar in this longer case. Complete recovery was not established. |
| Settlement | In run A the counters reached three settled, two corrected. | Corrections occur. No guaranteed number or field. |
| Harness and embed | Default 50 cycles passed in 1.700 s, explicit 60 passed in 2.024 s. Phone-sized public ETH embed drew two canvases, 501 bars and four ticks. | Useful independent pages, subject to F10 and F22. |


### Independent browser and core checks

- **Desktop fixture** at 1366×768. Mouse pan and wheel zoom worked. Recent 5m X-ray opened. Drag Measure covered 27 bars. Additional tests exercised all seven timeframe buttons, line/candles and EMA 20/50. No page errors on this path.
- **Touch fixture** at 390×844, DPR 2, rotated to 844×390. Tap, pan, pinch and long press worked. Pinch reduced the visible span from 33 to 20 five-minute intervals. Measure selected 11 bars. Card limitation in F15.
- **Four controls on both sizes.** Controlled duplicate injections incremented the counters. With distinct delayed frames I got five out-of-order and five late merges. Accelerated Drop produced “2 missing”, recheck moved 602 → 604 bars and healed 0 → 2. Kill reconnected once. These deterministic UI checks complement the real-time runs above.
- **Independent chart teardown.** Mounted the ESM in a separate host 60 times, alternated held touch and fling paths, destroyed twice, tracked one-shots, intervals, rAF, ResizeObserver, event listeners including media queries and remaining canvases. Peaks included 1 timeout, 1 interval, 2 frames, 1 observer and 10 listeners. Zero tracked survivors after destruction and after a 550ms wait. I found no chart-owned resource leak here. This does not prove eventual collection of all objects.
- **Tick contract.** Invalid prices/times reject, provider IDs override the fallback key and repeats refresh liveness. Earlier-than-window ticks were stale. A historical tick was counted ignored and the original close held. Distinct-time live OHLC and in-place late insertion worked. With multiple loaded frames a tick may be stale in one and usable in another. The 4,096 recent identities and 100,000-tick tape are bounded. See F04 for ties and F13 for the last history row.
- **Backfill.** Inserting 20 bars after 200 existing rows advanced a following view through index 219. A panned timestamp stayed anchored. A repeat settlement did not double-count the correction. Existing forming bars only widened high/low. A newly inserted current bucket can count as healed even while forming. The count is no substitute for inspecting actual missing times.
- **Indicators and axes.** After inserting the third close into [100,100,200,100], SMA(2) yielded [unavailable,100,150,150] and EMA(2) [unavailable,100,166.67,122.22]. Version invalidation recomputed the tail. UTC time labels on 500 rows at each supported interval were ordered with no adjacent duplicate strings in that sample. Time placement uses index spacing, UTC bucket math and UTC/local formatting. No exchange calendar or DST guarantee inferred.

## Task coverage against the pasted brief

These statuses apply to individual requirements. A partial means something material is missing from the evidence or behavior. I found no entire mandatory category absent.

| Requirement | Verdict | Evidence |
|---|---|---|
| Original reusable library, lean, no prohibited library | Met | Inspected source, bundle source lists and package exports. ESM, IIFE, core, declarations. No chart engine dependency found. |
| Own renderer and chart logic | Met | `src/core/frame.ts` emits commands. `src/render/canvas-layer.ts` interprets them on two canvases. |
| No heavy framework, bloated build chain or single demo script | Met | TypeScript modules, esbuild, tsc and Node tests. Server uses ws. |
| Historical data followed by roughly 1 Hz WebSocket updates | Partly met | Public BTC and ETH active. 143–144 suppressed prices over 150s for BTC. F03 can erase a tick. No simultaneous scale claim. |
| Smooth updates without flicker, leaks or layout jumps | Partly met | Dirty-frame batching and sync resizing worked. Independent teardown clean. F03, F10–11, F16–18 limit the guarantee. |
| Clean price and time scaling, consistent candles on resize | Partly met | Ordinary scales and rotation worked. F08 and F17 are visible exceptions. |
| Pan and zoom | Met | Desktop drag, wheel, touch drag and pinch. Anchor depends on follow mode, F16. |
| Crosshair and hover inspection | Met | Real mouse and emulated touch inspection. F15–16 cover compact detail and stationary hover. |
| Timeframe switching and continuity | Partly met | All seven loaded, panned overlap works. F03, F13, F16. |
| Predictable reconnects | Partly met | Browser reconnect and real backfill verified. Upstream visibility and policy exceptions in F06–07. |
| Duplicates, late and out-of-order handling | Partly met | Correct with distinct times and reliable identities. F04 covers provider ambiguity. |
| Missing intervals | Partly met | Real one- and two-bar repairs. History and session heuristics in F12. |
| State, data, scales and rendering separated | Met | Instrument and columns, model, scale functions, frame builder, Canvas interpreter and host are separable. |
| Portable explicit structures, coordinates and rules | Met | ES2022-only compile, headless Node execution and documented Dart mapping. See limitations below. |
| Init, set series/history, push updates, resize, destroy | Met | `createChart`, symbol/timeframe, set/prepend, tick/bar/backfill, resize, destroy all present. Edge contracts in F19. Multiple simultaneous overlay price series were never requested. |
| Easy integration in TS, vanilla JS and embedded views | Partly met | Consumer checks and script host succeeded. Scope of framing and snippet in F22–23. |
| Touch and mobile | Partly met | Core gestures work. F15, no physical phone result. |
| Chart-owned teardown | Met | Independent resource check and idempotence. Host cleanup remains separate. |
| Research all named tools, benchmark and justify choices | Partly met | Seven tools covered, own-engine timing reproduced. Some comparison claims contradicted. No common competitor workload shown. |
| Focus on valuable, reliable features | Partly met | Good scope. Analytical trust issues F01 and F05. |
| Two useful capabilities missing or awkward elsewhere | Partly met | Inspectable repair provenance and one-drag risk/efficiency are useful workflows. Exclusivity unproved, risk values need bounds. |
| Defend choices, alternatives and discarded approaches | Partly met | Real design trade-offs documented. Some historical experiments and alternative performance claims unverified. |
| Keep raw series out of globals and DOM | Partly met | Typed arrays and copied bars. Embed global lexical handle and opt-in debug access in F22. |
| Draw only the required view | Met | View arithmetic plus small overscan, candle column aggregation. Full indicator updates still cost O(n). |
| Be honest about client-side protection | Met | README explicitly concedes users can copy delivered data. F20–22 qualify deployment claims. |
| Live delivery, no slides, user-specified freeze | Partly met | Public pages worked at review time. Future uptime and the actual submission cannot be verified in advance. |

**Scope.** Keep TypeScript, plain Canvas 2D, the existing small build chain and the separate Node proxy. The requested deliverable is a working embeddable library and demonstrable decisions. A native Flutter build, framework adapters, WebGL, an indicator catalogue, order entry, AI prediction, an authentication product and slides are outside the pasted requirements. A comparative study is requested. No prescribed competitor speed threshold, video duration, repository visibility rule or additional submission format appeared in the supplied task.


## Audit of tests, architecture and published claims

### Commands and independent measurements

Reviewed working tree at `1b02e9b`, Node 24.16, using existing artifacts. Public page and script responses sampled matched the local site copies. I compared embedded source-map contents with implementation files for the app, harness and library variants. The published screenshot exists and shows the stated layout. A screenshot cannot establish feed provenance or accuracy.

| Check | Result | What this supports |
|---|---|---|
| `npm run typecheck` | Passed | Full project and separate ES2022-only core, no DOM or Node types. |
| `npm test` | 38/38 passed | 8 feed, 12 ingestion, 8 model, 10 scales/statistics. Limits below. |
| `npm run bench` 50k at 9px | 165 in range, 0.614 ms | 0.6 ms headline plausible on this host. |
| 50k at 0.5px | 3,021 in range, 1.325 ms | Candle level of detail exercised. |
| 150k at 0.5px | 3,033 in range, 2.089 ms | Published 1.9 ms plausible as another run. No evidence of 150k simultaneously drawn. |
| Existing artifacts, gzip | ESM 63,515 bytes raw, 22,866 gzip (22.33 KiB). Core 15,873 gzip (15.50 KiB). IIFE 23,153 (22.61 KiB). App 24,963 (24.38 KiB). | Printed 22.2/15.4 differ from my measurement. “About 22 KiB compressed browser library” is fair. |
| Consumer check | Strict in-memory TS consumer of `tickframe` and `tickframe/core` under bundler and Node16 resolution, runtime self-import and existing declarations passed. | Strong packaging evidence. No fresh external npm installation performed. |

`bench/frame.bench.ts:4–33` runs at 1600×800 DPR 2 with two EMAs, 20 warm-ups and 200 same-bar updates. It estimates text width, computes a view and builds commands. Canvas drawing, layout, compositor and network are outside this measurement. The browser HUD measures smoothed JS draw time, including overlay-only draws. Tick timing starts after ingestion and ends after JS drawing, before actual screen presentation. Heap is browser-specific. “Bars in memory” is for the active series.

### Do the tests assert their titles?

- **Ingestion** at `test/ingest.test.ts:17–136,151–end` covers basic duplicate IDs, distinct-time merges, a late hole, stale and protected history, invalid ticks, modern units, fills and correction memory. The 300 shuffles really run with a seeded random sort of 40 distinct times, one earlier anchor and two timeframes. Assertions compare timestamps and OHLC, excluding volume, feed sequencing, ties and an unanchored first arrival. Lines 137–149 overwrite the malformed row with a valid duplicate before asserting. Sorting, dropping and last-wins are covered. Repair of that row is unproved by this test.
- **Feed** at `test/feed.test.ts:94–191` exercises subscriptions, resubscription, backoff bounds, silence, retries, stop and sequencing with fakes. The stop case starts after the socket has dropped. Silence means no response at all. Equal identities are checked without feeding them through the engine. Lines 192–221 say “drops” yet never call `dropFor`. They assert duplication, an explicit short delay, reverse order and close. No real minute-boundary or REST recovery test there.
- **Model** at `test/model.test.ts:18–116` covers basic paging, follow/pan, a gap event, headless commands and two delay steps. Lines 48–56 place the insert at index 50 after the panned right edge near 45. The assertion passes even without shifting earlier indices. The centre test uses overlapping cached series and allows ten minutes of error. The cap test checks length and last time only. No anchored viewport assertion there.
- **Scales** at `test/scales.test.ts:11–93` tests useful arithmetic, clamps and precision. Cursor testing calls the scale primitive, bypassing model follow behavior. Empty clamp checks only following. Run-up and volatility positivity do not verify their magnitudes. The series helper uses tiny timestamps interpreted as seconds. No formatted flat-axis, X-ray order, actual DOM teardown, server or host-race regression in the suite.
- **Best small test additions** if fixing these defects are the F01 wick-order table, F03 late response, F04 price return, F05 high-to-close, F08 symbol reset and F09 empty reply. Keep the independent teardown check as a separate acceptance test.

### Layer boundaries

`src/core` is genuinely portable at the source-logic level. I found about 2,663 lines, typed columns and explicit update rules. Time and price functions, indicators and statistics run headlessly. `src/core/frame.ts:65–137` computes the view and updates model axis width and last range. It is not a purely functional pass. The draw list crosses into the 233-line Canvas interpreter. The DOM layer supplies real text widths, pointer handling, resizing, clocks and scheduling. The feed supplies provider parsing and sequencing. The demo owns REST, retries, symbol and checkbox policy. Porting the core alone will not reproduce that last layer.

`tsconfig.core.json:6–9` excludes the usual browser and Node globals. It cannot forbid every ES global or clock read. The current calculations accept supplied times. Local date formatting still depends on the host timezone. `scripts/build.mjs:52–62` bundles and emits declarations. Run the separate typecheck for the portability gate. A [Flutter CustomPainter](https://api.flutter.dev/flutter/rendering/CustomPainter/paint.html) adapter is credible. Text metrics, pixel snapping, input, event timing and disposal require host work and comparison tests.


### README and documentation claims

| Reference | Finding |
|---|---|
| README 3–17, opening, artifacts, stats | From-scratch engine, working public routes, screenshot, no browser package dependency and declarations verified. Installed root package declares ws for the server. F10 and F23 qualify lifecycle and timing. |
| README 23–29 and Research 24–30, feed observations | I observed repeated same-minute crypto frames, active weekend BTC and REST lag sufficient to create a gap. The original 89/168 sample, an invariant minute cadence or publication delay, trial-plan entitlements, stock/FX weekend behavior and absence of volume across the plan have no independently reproducible evidence here. Repeated prices can change the close when a price returns, F04. The volume display checks the latest 300 rows, not all history (`src/core/frame.ts:52–55`). |
| README 31–40, differentiators and Chaos | The four controls operate below the feed client. They simulate selected failure modes in the browser and leave the server upstream untouched. F01, F02, F05–07 and F16 limit the result. See competitor table for exact statements. |
| README 42–81, quick start and examples | Commands exist. Existing artifacts loaded without a build. The listed plain Node invocation needs default TypeScript stripping, enabled on the 22.x line from **22.18**. The stated 22.6 requires explicit flags and was not tested. Use the tested Node 24. The TS snippet is illustrative with timing and message-shape defects in F23. The embed is a compact working example with F03 and F22 limits. [Node TypeScript documentation](https://nodejs.org/api/typescript.html). |
| README 83–102, API and input | Listed methods/events present. Verified copy, resize and lifecycle behavior. Set history sorts, dedupes and repairs finite OHLC. History, live bar and range boundaries need F19. `destroy` is idempotent and guards mutations. Read methods can still return status or empty values, so “every later call is a no-op” is imprecise. Wheel/pinch anchoring, fit and M state have F15–16 limits. |
| README 104–128 and Porting 3–42, architecture | Architecture diagram tracks the source. Separate typecheck establishes compilation. The normal build emits declarations. Current WebView page has no JS bridge. No Dart port, actual Flutter rendering, gesture parity or JavaScript channel was verified. Layer and API mappings are proposals. Porting should carry tested rules including their tie/partial behavior. |
| README 130–142, R1–R8 | R1 finite and positive tick price validation verified. R2 bounded repeat detection works, ambiguous identity caveat F04. R3 live append reports gaps. R4 distinct-time merge works, tied-time claim overstates. R5 inserts, anchoring evidence above. R6 stale within the described loaded window and with multiple-series caveat. R7 protected authoritative rows confirmed, last history row defaults forming. R8 replaces/settles and heals, current row exception and polling limits F13. The sequencer's delayed-raw rule can affect open and close, F04. |
| README 144–149, hygiene | No row DOM and copy getters verified. Public handles and frames F22. Visible indices use coordinate arithmetic, not binary search. Timestamp lookups do use binary search. LOD applies to low-zoom candles, not every series type or computation. Client-side protection limits are candid. Server budget and boundary assessment below. |
| README 151–164 and Decisions D23–24, scope | Omitted features and repo map match the project. Wrapper-size and worker-performance estimates were not tested. In the current project, proxy serves data without viewer entitlements. |
| Decisions D1–D7, technical choices | The dual surfaces, batches, index axis, typed columns, single ingestion authority and lack of forward-filled flat bars check out. SVG can batch many marks in a single path. The bench cannot settle SVG layout or WebGL fill rate. “1:1 Canvas” overstates the port. D3 daily rule is reversed. D5 competitor exception and D6 ties matter. D7 restore can also come from a late real price. |
| Decisions D8–D12b, feed | Settlement is real. D9 arrival offsets are simulated. D10 ring is present. D11 cache and stated delay sequence are real for successful incomplete ranges. D12 is true for live append events in loaded series when repair is enabled. D12b follow/append fix works. The checkbox universality is false, F06. Original discarded versions and feed measurements remain historical accounts. |
| Decisions D13–D22, UX | Socket wrapper, deferred first request, disposer, frame batching, candle LOD, indicator cache and compact legend exist. D14 first request is deferred. D14b backs off reported failures, not successful empties. D15 harness scope F10. D16 absolute no-shift wording F17. D18/D19 cost only in the measured workload. D20 loaded-context limits F16. D21 mobile card omission F15. D22 prevents an assumed high-to-low order, omits high-to-close F05. |
| Checklist 9–16, 22–30, 36–38, 44–51 | 34 is stale, 38 passed. Checklist's done-and-demoable claims do not supersede the task coverage table. Decision numbering includes D12b and D14b. Freeze availability remains future. |
| Demo 3–45 | F01–02, F04–06, F08, F10, F13, F16, F18 and F22–24 affect spoken claims or sequence. Use the run below. |

### Competitor research audit

The docs show product selection and research. They do not show a common benchmark, trial logs or user sessions. The useful claim is reduced workflow friction. API support and an out-of-the-box workflow are separate questions.

| Tool and reference | Judgment and primary evidence |
|---|---|
| TradingView, Research 9 and 19–22 | **Strategy-tester-only is false.** Pine exposes lower-timeframe arrays for chart indicators. Bar Magnifier is specifically a backtest feature. The range drawing tools also report volume in documented modes. I found no primary claim that TradingView exposes this exact repair-provenance workflow. No proof that every script or plan lacks selection risk analysis. “One drag gets risk estimates and efficiency without authoring a script” is defensible as our interaction. [Intrabar arrays](https://www.tradingview.com/pine-script-docs/faq/other-data-and-timeframes/), [Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/), [Range drawing tools](https://www.tradingview.com/support/solutions/43000516996-date-and-price-range-drawing-tools/). |
| Lightweight Charts, Research 10/19 and Decisions D5 | **Default older update can fail.** Version 5.2 supports `update(bar, true)` on an existing historical point. Arbitrary historical inserts and provider feed policy are distinct issues. Whitespace can be explicit. Delete the universal “throws on old update” claim. [ISeriesApi](https://tradingview.github.io/lightweight-charts/docs/5.2/api/interfaces/ISeriesApi). |
| Highcharts Stock, Research 11 | **Append-only is false.** `addPoint` can insert by x, and Stock groups data. Candle pixel aggregation here is analogous, with different grouping semantics. SVG need not have one node per bar. Licenses depend on use. [Series API](https://api.highcharts.com/class-reference/Highcharts.Series), [Stock grouping](https://www.highcharts.com/docs/stock/data-grouping), [SVG paths](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Attribute/d), [Highcharts license](https://www.highcharts.com/license). |
| amCharts, Research 12 | Broad stock scope is a fair comparison. **A paid commercial license is not universally required.** Free use with branding is offered. “Heavy” needs a version, entry point and measured compressed size. [amCharts distribution](https://www.amcharts.com/download/). |
| ECharts, Research 13 | Dynamic examples use `setOption`, with differential application. There is no measured basis here for requiring a full reset on each tick. Distinguish its general API from Tickframe's feed-policy defaults. [ECharts dynamic data](https://echarts.apache.org/handbook/en/how-to/data/dynamic-data/). |
| uPlot, Research 14 | **Ordinal x is built in** as distribution 2. Columnar inputs and compact Canvas focus are fair. No local bundle or drawing speed comparison performed. [uPlot declarations](https://raw.githubusercontent.com/leeoniya/uPlot/master/dist/uPlot.d.ts). |
| D3, Research 15 | A toolkit that leaves interaction integration to the host. **D3's documented ticks use 1, 2 and 5** as step factors. 2.5 is Tickframe's choice. D3 includes Canvas-compatible APIs. [D3 ticks](https://d3js.org/d3-array/ticks), [D3 geoPath](https://d3js.org/d3-geo/path). |


### Server and data hygiene evidence

- The key enters provider REST and WS requests on the server (`server/server.ts:18–35,105–115,185–188`). Client requests observed went to the demo’s HTTP and WS origin. I scanned the served artifact types for credential markers without matching against the real key. Source maps are public. The error scrubber removes the literal key from provider errors. I did not open the credential file or verify the quota associated with it.
- The source does enforce 90 REST history calls per attributed IP per minute and 300 upstream cache misses per process per minute. It coalesces identical in-flight keys and keeps up to 500 cached results. Recent results live 5s, eligible old pages 10 minutes. Every distinct query can occupy its own slot. The IP map clears after 10,000 keys and the windows reset abruptly. The global implementation cap does not establish the account's quoted 610 credits/minute or billed credits per route. WS allows at most five concurrent symbols per client and 12 upstream. That is a subscription cap. No dedicated WS message-rate quota, origin check or idle-session policy is visible. See F20–21.
- Valid history requests have a constrained symbol shape and bounded count. The visible app assigns user-derived status via text and canvas labels. I did not observe price data in DOM attributes. Static success responses send nosniff, no-referrer and SAMEORIGIN. The public health endpoint reports connection and quota counters. The frontend can use TLS through the tunnel. Any authorized browser user can still copy delivered bars, live prices and pixels, as the README says.

## Five-minute run I would use

**Prepare before the demo.** Use a normal desktop-sized active 1m BTC/USD tab and a separate 1m BTC/USD gap view. Place them side by side if the browser throttles hidden tabs, then maximize the view being shown. Give the drop view a head start with Auto-heal off, roughly 150 seconds plus time for the next price. Starting a little after the half-minute often shows two missing minutes, though one is enough. Do not run other buttons there. Catch the seam before rechecking. Pre-open the harness with `?n=60`, embed and a local tab. Check they are populated before screen share, and record baseline counters. Keep the source README accessible.

| Time | What to show | What you can say with confidence |
|---|---|---|
| 0:00–0:40 | Live BTC 1m, pan into history then zoom, tap End to return. | “This is our Canvas engine streaming Twelve Data through our proxy. The browser library is about 22 KiB gzip.” Claim a pointer anchor while panned. |
| 0:40–1:25 | Measure a continuous visible range. Show return and efficiency first. Optional hover on a completed recent 5m row. | “This shows risk estimates with our assumptions.” On the shipped X-ray, describe the displayed line as samples or one-minute closes. Do not repeat the high-first wording as a fact. If uncorrected and prominent, skip that card. |
| 1:25–2:20 | Back on 1m, Duplicate burst. Trigger Out-of-order if prices are arriving and let it run while discussing the other tab. | Point to actual changes since baseline. Price arrivals, jitter and deduplication affect the counts. Confirm the held frames were released before interpreting counters. |
| 2:20–3:20 | Gap view, show seam and its times. Re-enable Auto-heal. Point to recovered bars or marks if they appear. | “We leave absent intervals visible. When the provider publishes a bar, reconciliation can restore it with provenance.” If no fill by your cutoff, show the pending state and the prior recording labelled as such. |
| 3:20–3:55 | Active tab, Kill socket. Observe badge, reconnect count and successful price. Point to a correction dot only if one is present. | “This closed my browser socket. It resubscribed and requested the outage window.” Claim restored bars only when a previously absent timestamp returns. |
| 3:55–4:45 | Harness and plain embed. Run 60 if the tab is responsive. | “Zero tracked intervals, listeners, animation frames, observers and DOM canvases at the end.” Explain chart versus host ownership. “The same core runs without DOM types in Node.” |
| 4:45–5:00 | Close with the two workflows. | “A missing candle is visible and a repair is traceable. I can drag across a move and examine its return, risk estimates and efficiency.” |

**Fallback.** Public tab fails while origin and ISP work → share the already running `http://localhost:8787/` and associated pages on screen. Remote judges will need the public link, so use any organizer-approved channel to explain the outage. If the provider fails but the page is open, keep existing history visible and show the harness. If the host or internet is down, use a previously captured, explicitly labelled demo recording or screenshot plus source. I verified localhost responds. I did not find or produce a backup recording within this review.

## Limits

I used emulated touch and desktop Chromium. I did not test Safari, Firefox, a physical phone, Android WebView, Flutter, DST transitions, provider-side disconnects, non-crypto market sessions, load or long-session heap retention. I did not install from scratch, rebuild, change deployment, inspect credentials or run active security probes. The actual judging environment and any Slack instructions absent from the pasted brief remain unverified. Through the review, the only repository edit was this file.

