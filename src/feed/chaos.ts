import type { SocketFactory, SocketLike } from './feed-client.ts';

export interface ChaosStats {
  duplicated: number;
  delayed: number;
  dropped: number;
  kills: number;
}

export interface ChaosControls {
  /** Re-deliver the next `n` price frames twice, plus a replay of the last 3. */
  duplicateBurst(n?: number): void;
  /**
   * Hold the next `n` price frames and release them late, in reverse order. Without `delayMs` they are released
   * just after the current minute closes, so they arrive stamped for a bar that is no longer the live one.
   */
  outOfOrder(n?: number, delayMs?: number): void;
  /** Swallow price frames for `ms` (heartbeats still pass): creates a missing interval. */
  dropFor(ms: number): void;
  /** Close the socket abruptly, like a network drop. */
  kill(): void;
  readonly stats: ChaosStats;
  dispose(): void;
}

/**
 * Fault injection BELOW the feed client: the chart and the client see real disorder,
 * exactly as a flaky network would deliver it. Used by the demo's chaos panel and the tests.
 */
export function withChaos(inner: SocketFactory, timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(id: unknown): void } = globalThis as never): { factory: SocketFactory; controls: ChaosControls } {
  let current: SocketLike | null = null;
  let dupLeft = 0;
  let holdLeft = 0;
  let holdDelay: number | undefined;
  let held: unknown[] = [];
  let dropUntil = 0;
  const recent: unknown[] = [];
  const pending = new Set<unknown>();
  const stats: ChaosStats = { duplicated: 0, delayed: 0, dropped: 0, kills: 0 };
  let deliver: ((data: unknown) => void) | null = null;

  const isPrice = (data: unknown): boolean => typeof data === 'string' && data.includes('"event":"price"');

  const factory: SocketFactory = (url) => {
    const real = inner(url);
    const proxy: SocketLike = {
      get readyState() {
        return real.readyState;
      },
      send: (data) => real.send(data),
      close: (code, reason) => real.close(code, reason),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    current = real;
    const emit = (data: unknown): void => proxy.onmessage?.({ data });
    deliver = emit;
    real.onopen = (ev) => proxy.onopen?.(ev);
    real.onerror = (ev) => proxy.onerror?.(ev);
    real.onclose = (ev) => {
      if (current === real) current = null;
      proxy.onclose?.(ev);
    };
    real.onmessage = (ev) => {
      const data = ev.data;
      if (!isPrice(data)) {
        emit(data);
        return;
      }
      if (Date.now() < dropUntil) {
        stats.dropped++;
        return;
      }
      recent.push(data);
      if (recent.length > 3) recent.shift();
      if (holdLeft > 0) {
        holdLeft--;
        held.push(data);
        if (holdLeft === 0) {
          const batch = held.reverse();
          held = [];
          const id = timers.setTimeout(() => {
            pending.delete(id);
            for (const m of batch) {
              stats.delayed++;
              deliver?.(m);
            }
          }, holdDelay ?? 60_000 - (Date.now() % 60_000) + 1500);
          pending.add(id);
        }
        return;
      }
      emit(data);
      if (dupLeft > 0) {
        dupLeft--;
        stats.duplicated++;
        emit(data);
      }
    };
    return proxy;
  };

  const controls: ChaosControls = {
    duplicateBurst(n = 8) {
      dupLeft += n;
      for (const m of recent) {
        stats.duplicated++;
        deliver?.(m);
      }
    },
    outOfOrder(n = 5, delayMs) {
      holdLeft = n;
      holdDelay = delayMs;
    },
    dropFor(ms) {
      dropUntil = Date.now() + ms;
    },
    kill() {
      if (current) {
        stats.kills++;
        current.close(4002, 'chaos kill');
      }
    },
    get stats() {
      return { ...stats };
    },
    dispose() {
      for (const id of pending) timers.clearTimeout(id);
      pending.clear();
      held = [];
      deliver = null;
    },
  };
  return { factory, controls };
}
