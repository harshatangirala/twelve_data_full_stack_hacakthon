// The README's integration example, kept in the repo so `npm run typecheck` proves it compiles against the real API.
import { createChart, FeedClient } from '../src/index.ts';

export function mountChart(el: HTMLElement, symbol = 'BTC/USD', wsUrl = 'wss://your.host/ws'): () => void {
  const chart = createChart(el, { symbol, timeframe: '1m', continuous: true });

  const abort = new AbortController();

  chart.on('requestHistory', async ({ symbol, timeframe, before, count }) => {
    try {
      const q = new URLSearchParams({ symbol, tf: timeframe, count: String(count), ...(before ? { before: String(before) } : {}) });
      const res = await fetch(`/api/history?${q}`, { signal: abort.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { bars } = await res.json();
      if (before === null) chart.setHistory(bars, { timeframe });
      else chart.prependHistory(bars, { timeframe, exhausted: bars.length === 0 });
    } catch {
      chart.historyFailed(before);
    }
  });

  const feed = new FeedClient({
    url: wsUrl,
    symbols: [symbol],
    onTick: (_sym, tick) => chart.pushTick(tick),
    onStatus: (s) => chart.setFeedStatus({ state: s.state === 'open' ? 'live' : s.state === 'stopped' ? 'offline' : s.state, attempt: s.attempt, retryAt: s.retryAt }),
    onReconnect: () => chart.noteReconnect(),
  });
  feed.start();

  return () => {
    abort.abort();
    feed.stop();
    chart.destroy();
  };
}
