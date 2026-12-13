# Porting to Flutter (and other non-browser hosts)

The brief asks the core to move to Flutter without a rewrite of its logic. Here is how each layer maps, and what a port actually has to write.

## Two routes

1. **Today, no port:** load `tickframe.iife.js` in a WebView (`webview_flutter`) and drive it through a JavaScript channel (`setHistory`, `pushTick`, `destroy`). `embed.html` is the kind of page it would load; the channel itself (a few lines mapping messages to those calls) is not built in this repo, and we have not run it in a WebView. This costs nothing, but you pay for a WebView.
2. **Native:** port `src/core` to Dart (about 2,900 lines of plain TypeScript with no DOM, no timers and no globals, enforced by `tsconfig.core.json`), and write the two thin host layers below.

## Layer map

| Tickframe (TypeScript) | Flutter (Dart) | Notes |
|---|---|---|
| `BarSeries` columns: `Float64Array t,o,h,l,c,v,ft,lt`, `Uint8Array src` | `Float64List`, `Uint8List` | Same growth and insert logic (`setRange` for `copyWithin`). |
| `Instrument.applyTick`, rules R1–R8 | Same functions | Pure arithmetic on columns; the tests port directly to `package:test`. |
| `TickTape`, `sanitizeBars`, `rangeStats`, `computeIndicator` | Same | Pure. |
| `time-scale.ts`: `indexToX`, `xToIndex`, `zoomAt`, `panBy`, `clampView` | Same | Logical-index math; doubles only. |
| `price-scale.ts`, `time-axis.ts`, `format.ts` | Same, plus `intl` for dates | Time-zone handling: `local` / `UTC` only, as in TS. |
| `ChartModel` (state, dirty flags, events) | `ChangeNotifier` or a plain class with a `StreamController` per event | `Emitter` ≈ `StreamController.broadcast()`. |
| `computeView`, `buildMain`, `buildOverlay` → `Cmd[]` | Same → `List<Cmd>` (sealed classes) | The display list is the contract. |
| `CanvasLayer.draw(cmds)` (Canvas 2D) | `CustomPainter.paint(canvas, size)` | `fill`/`rect` → `drawRect`/`drawRRect`; `segs` → `drawLine` batch or `drawRawPoints(PointMode.lines)`; `poly` → `Path` + `drawPath`; `text` → `TextPainter`; `clip` → `canvas.save(); clipRect(...)`. |
| Device-pixel snapping (`floor(x) + 0.5` for odd widths) | Same, using `MediaQuery.devicePixelRatioOf` | Keeps 1 px lines crisp. |
| `Measure` (text width) | `TextPainter(...).layout().width`, cached | The core only needs a function `(text, size, weight, mono) → width`. |
| Two canvas layers | Two `CustomPaint`s in a `Stack`, each with `RepaintBoundary` | The overlay repaints alone on crosshair moves. |
| rAF scheduler + dirty mask | `SchedulerBinding.scheduleFrameCallback` or `markNeedsPaint` | Same "mark dirty, paint once per frame" model. |
| `ResizeObserver` | `LayoutBuilder` / `SizeChangedLayoutNotifier` | Call `model.setSize(w, h, dpr)`. |
| Pointer, wheel, pinch, long-press (`input.ts`) | `Listener` + `GestureDetector` (`onScaleUpdate` for pinch and pan, `onLongPressStart`) | The input layer only calls model methods (`pan`, `zoomAt`, `setCrosshair`, `beginMeasure`); that interface ports as-is. |
| 1 s overlay ticker | `Timer.periodic` | Cancelled in `dispose()`. |
| `Disposer` | `State.dispose()` cancelling subscriptions, timers and tickers | Same discipline. |
| `FeedClient` (injected `Timers` and socket factory) | `web_socket_channel` + `Timer` | Backoff, heartbeat, watchdog and resubscribe are pure logic around the injected pieces; the TS tests already run them with fake timers and sockets. |
| `StampSequencer` | Same | Pure. |

## What stays identical

- The update rules and their tests (the strongest guarantee that both ports behave the same).
- The display-list command set, so screenshots of both renderers can be compared command by command.
- The public API names: `setHistory`, `prependHistory`, `pushTick`, `applyBackfill`, `setTimeframe`, `describe`, `destroy` → `dispose`.

Nothing here has been ported yet: this is the plan and the reasons it should be mechanical, not a demonstrated port. Text metrics, pixel snapping, gesture parity and event timing need comparison tests against the TypeScript build.

## What a port must not do

- Read the clock inside the core. `now` is always passed in (`applyTick(tick, now)`, `buildOverlay(..., now)`), which is why the core is testable and deterministic.
- Put rendering decisions in the model, or model state in the painter. The display list is the only crossing.
