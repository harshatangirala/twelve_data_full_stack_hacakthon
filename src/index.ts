// Public entry point. The core (src/core) is usable on its own; this adds the browser host and feed tools.
export * from './core/index.ts';
export { createChart, type ChartApi, type CreateChartOptions, type RenderStats, type BackfillResult } from './dom/chart.ts';
export { CanvasLayer } from './render/canvas-layer.ts';
export { FeedClient, parseTwelveData, type FeedClientOptions, type FeedClientStatus, type FeedMessage, type SocketFactory, type SocketLike, type Timers } from './feed/feed-client.ts';
export { StampSequencer } from './feed/sequencer.ts';
export { withChaos, type ChaosControls, type ChaosStats } from './feed/chaos.ts';
