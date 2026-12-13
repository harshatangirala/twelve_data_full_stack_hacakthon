# Brief checklist (taken word by word from the task)

Status: `[x]` done and demoable · `[~]` partial · `[ ]` not done. Each line names where it lives and how we prove it.

## Non-negotiable constraints

| # | | Requirement (brief wording) | Where | Proof |
|---|---|---|---|---|
| C1 | [x] | "Build a lean, flexible charting library from scratch. No Chart.js, no TradingView Lightweight Charts, no uPlot" | `src/` | `package.json`: zero runtime dependencies; 21.7 KB gzip |
| C2 | [x] | "No heavy frontend framework, no one-off script" | whole repo | Vanilla TS modules, 34 tests, benchmark |
| C3 | [x] | "Write the charting logic and rendering yourself. Canvas is a good fit" | `src/core`, `src/render` | Canvas 2D display-list interpreter |
| C4 | [x] | "Framework-agnostic core... Skip React, Vue, Angular, and bloated build chains" | `scripts/build.mjs` | One esbuild script; Node runs the TS tests natively |
| C5 | [x] | "Keep chart state, data and time-scale math, and rendering in separate layers" | `src/core` / `src/render` / `src/dom` | `tsconfig.core.json` compiles the core with no DOM lib |
| C6 | [x] | "Clear API... init, setting series and history, pushing live updates, resizing, and destroying cleanly" | `src/dom/chart.ts` | README API table |
| C7 | [x] | "Think beyond the browser... data structures, coordinate mapping, and update rules explicit" | `docs/PORTING.md`, README rules R1–R8 | Display list + typed columns map 1:1 to Flutter |
| C8 | [x] | Running in production at code freeze; live demo, no slides | `server/server.ts` + Cloudflare tunnel (`RUN_PUBLIC.cmd`) | Public URL in README |

## Mechanics that must work

| # | | Requirement | Where | Proof |
|---|---|---|---|---|
| M1 | [x] | "Load historical data, then apply live WebSocket events" | `instrument.ts`, `feed-client.ts`, server WS fan-out | Live BTC/USD, ETH/USD from Twelve Data |
| M2 | [x] | "no flicker, memory leaks, or layout jumps" | rAF dirty flags, sync resize draw, monotonic axis, view anchoring | `harness.html`: 0 leaks over 60 cycles |
| M3 | [x] | "Clean scaling, pan and zoom, crosshair and hover inspection, timeframe switching" | `time-scale.ts`, `price-scale.ts`, `input.ts` | Mouse, wheel, keys, pinch, axis drag |
| M4 | [x] | "predictable handling of reconnects and out-of-order or duplicate updates" | Rules R1–R8, `FeedClient`, `StampSequencer` | Chaos lab: duplicate burst, out-of-order, kill socket |
| M5 | [x] | "survive ... missing intervals" | Gap seams, `gap` event, REST heal with retries, settlement | Chaos lab: drop 2½ min |
| M6 | [x] | "scales and candles stay consistent across zoom, pan, resize, and timeframe switches" | Context-preserving TF switch, right-anchored resize | Live demo; model tests |
| M7 | [x] | "solid touch and mobile support" | Pointer events: pan, pinch, long-press inspect; compact legend | 390 px layout checked |
| M8 | [x] | "Does destroy() clean up every listener, loop, and timer?" | `Disposer` | `harness.html` PASS |
| M9 | [x] | "TypeScript, vanilla JS, embedded views" / "wire it into a test harness quickly" | ESM + IIFE builds | `embed.html`, `harness.html` |

## Data hygiene

| # | | Requirement | Where |
|---|---|---|---|
| H1 | [x] | "keep raw series out of globals and DOM nodes" | Typed arrays in closures; canvas-drawn labels; `getBars()` copies; demo global only with `?debug=1` |
| H2 | [x] | "render only what the current view needs" | Binary-searched visible range; per-pixel-column LOD |
| H3 | [x] | "stay honest about what can and can't be protected client-side" | README "Data hygiene, and what cannot be protected"; DECISIONS D24 |

## Product judgment

| # | | Requirement | Where |
|---|---|---|---|
| P1 | [x] | "Study existing tools like TradingView (and Lightweight Charts), Highcharts Stock, amCharts, ECharts, uPlot, and D3" | `docs/RESEARCH.md` |
| P2 | [x] | "choose a focused set of high-value features. Build them reliably, not broadly" | README; DECISIONS D23 |
| P3 | [x] | "at least two genuinely useful capabilities that are missing or awkward in tools like TradingView" | Bar X-ray, Instant Measure, feed-integrity layer + settlement |
| P4 | [x] | "be ready to argue for every decision... what I tried, what I rejected, and why" | `docs/DECISIONS.md` (24 entries) |

## Explicitly not needed (left out, with reasons in DECISIONS D23)

Drawing-tool zoo, indicator catalogue, chart-type zoo, social features, AI predictions, slides, framework wrappers.
