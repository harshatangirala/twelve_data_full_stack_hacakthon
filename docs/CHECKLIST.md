# Brief checklist (taken word by word from the task)

Status: `[x]` done and demoable · `[~]` partial · `[ ]` not done. Each line names where it lives and how we prove it in the demo.

## Non-negotiable constraints

| # | Requirement (brief wording) | Where | Proof in demo |
|---|---|---|---|
| C1 | "Build a lean, flexible charting library from scratch. No Chart.js, no TradingView Lightweight Charts, no uPlot" | `src/` | `package.json` has zero runtime dependencies |
| C2 | "No heavy frontend framework, no one-off script" | whole repo | Vanilla TS, modules, tests |
| C3 | "No third-party charting libraries. Write the charting logic and rendering yourself. Canvas is a good fit" | `src/core`, `src/render` | Canvas 2D renderer we wrote |
| C4 | "Framework-agnostic core. TypeScript and vanilla JS... Skip React, Vue, Angular, and bloated build chains" | `scripts/build.mjs` | One esbuild script, no config zoo |
| C5 | "Keep chart state, data and time-scale math, and rendering in separate layers" | `src/core` (state + math), `src/render` (pixels), `src/dom` (browser glue) | `npm run typecheck` checks `src/core` with **no DOM lib** |
| C6 | "Clear API... init, setting series and history, pushing live updates, resizing, and destroying cleanly" | `src/dom/chart.ts` | `createChart`, `setHistory`, `pushTick`, `resize`, `destroy` |
| C7 | "Think beyond the browser... data structures, coordinate mapping, and update rules explicit" | `docs/PORTING.md`, `src/core/*` | Display list + typed arrays map 1:1 to Flutter |
| C8 | Running in production at code freeze, live demo, no slides | GitHub Pages | Public URL |

## Mechanics that must work

| # | Requirement | Where | Proof |
|---|---|---|---|
| M1 | "Load historical data, then apply live WebSocket events (~1 event per second per symbol)" | `instrument.ts`, `feed-client.ts` | Live BTC/USD |
| M2 | "no flicker, memory leaks, or layout jumps" | rAF dirty-flag scheduler, sync resize draw, monotonic axis width, view anchoring on insert | Harness page, perf HUD |
| M3 | "Clean scaling, pan and zoom, crosshair and hover inspection, timeframe switching" | `time-scale.ts`, `price-scale.ts`, `input.ts` | Mouse, wheel, keys, pinch |
| M4 | "predictable handling of reconnects and out-of-order or duplicate updates" | `instrument.ts` rules, `feed-client.ts` backoff + backfill | Chaos panel buttons |
| M5 | "survive ... missing intervals" | gap detection, gap seams, self-healing backfill | "Drop 2 min" chaos button |
| M6 | "scales and candles stay consistent across zoom, pan, resize, and timeframe switches" | time-anchored TF switch, right-anchored resize | Live demo |
| M7 | "solid touch and mobile support" | pointer events: pan, pinch, long-press inspect, tap | Phone / device toolbar |
| M8 | "Does destroy() clean up every listener, loop, and timer?" | `Disposer` | `harness.html` counts listeners/rAF/timers/observers globally |
| M9 | "wire it into a test harness quickly without touching internals" / "TypeScript, vanilla JS, embedded views" | `dist/tickframe.iife.js`, ESM, iframe | `embed.html`, `harness.html` |

## Data hygiene

| # | Requirement | Where |
|---|---|---|
| H1 | "keep raw series out of globals and DOM nodes" | Typed arrays inside closures; legend/tooltip drawn on canvas; API returns copies |
| H2 | "render only what the current view needs" | Binary-searched visible range, per-pixel-column LOD when zoomed out |
| H3 | "stay honest about what can and can't be protected client-side" | README "Data protection" section |

## Product judgment

| # | Requirement | Where |
|---|---|---|
| P1 | "Study existing tools like TradingView (and Lightweight Charts), Highcharts Stock, amCharts, ECharts, uPlot, and D3" | `docs/RESEARCH.md` |
| P2 | "choose a focused set of high-value features. Build them reliably, not broadly" | README feature table |
| P3 | "Build at least two genuinely useful capabilities that are missing or awkward in tools like TradingView" | Bar X-ray (intrabar path), Instant measure (risk stats), Feed-integrity layer |
| P4 | "be ready to argue for every decision... what I tried, what I rejected, and why" | `docs/DECISIONS.md` |

## Explicitly not needed (leave out, say why)

- Drawing-tool zoo, 100-indicator catalogue, chart-type zoo, social features, AI predictions.
- Slides (the demo is the product).
- Framework wrappers (React/Vue bindings can be 20 lines on top of the API, later).
