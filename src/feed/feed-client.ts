import type { Tick } from '../core/types.ts';
import { StampSequencer } from './sequencer.ts';
import { normalizeTime } from '../core/timeframe.ts';

/** The subset of WebSocket the client needs. Real sockets, test fakes and the chaos wrapper all fit. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  now(): number;
}

export type FeedMessage =
  | { type: 'tick'; symbol: string; tick: Tick }
  | { type: 'status'; ok: boolean; fails: string[]; message?: string }
  | { type: 'heartbeat' }
  | { type: 'other' };

export type FeedClientState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'stopped';

export interface FeedClientStatus {
  state: FeedClientState;
  attempt: number;
  retryAt?: number;
  lastMessageAt: number;
  error?: string;
}

export interface FeedClientOptions {
  url: string | (() => string);
  symbols: string[];
  socketFactory?: SocketFactory;
  timers?: Timers;
  /** Translate a raw frame to a FeedMessage. Default: Twelve Data price stream format. */
  parse?: (raw: unknown) => FeedMessage | null;
  onTick: (symbol: string, tick: Tick) => void;
  onStatus?: (status: FeedClientStatus) => void;
  /** Fired after a successful reconnect, so the host can backfill the outage window. */
  onReconnect?: (info: { downtimeMs: number; since: number }) => void;
  heartbeatMs?: number;
  /** No message for this long while open: treat the socket as dead and reconnect. */
  staleMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  random?: () => number;
  /** Order equal-stamped frames by arrival (see StampSequencer). Default true. */
  sequenceStamps?: boolean;
}

const OPEN = 1;

/** Twelve Data `quotes/price` frames: {event:'price', symbol, timestamp (s), price, day_volume?}. */
export function parseTwelveData(raw: unknown): FeedMessage | null {
  let msg: unknown = raw;
  if (typeof raw === 'string') {
    try {
      msg = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (m.event === 'price') {
    const symbol = String(m.symbol ?? '');
    let time = typeof m.timestamp === 'number' ? m.timestamp : typeof m.timestamp === 'string' ? Date.parse(m.timestamp) : NaN;
    if (!Number.isFinite(time) && typeof m.datetime === 'string') time = Date.parse(m.datetime);
    const price = typeof m.price === 'number' ? m.price : Number(m.price);
    const dayVolume = m.day_volume === undefined ? undefined : Number(m.day_volume);
    return { type: 'tick', symbol, tick: { time, price, dayVolume: Number.isFinite(dayVolume) ? dayVolume : undefined } };
  }
  if (m.event === 'subscribe-status') {
    const fails = Array.isArray(m.fails) ? (m.fails as Array<Record<string, unknown>>).map((f) => String(f.symbol ?? f)) : [];
    return { type: 'status', ok: m.status === 'ok', fails, message: typeof m.message === 'string' ? m.message : undefined };
  }
  if (m.event === 'heartbeat') return { type: 'heartbeat' };
  return { type: 'other' };
}

const defaultTimers = (): Timers => ({
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
  now: () => Date.now(),
});

/**
 * Reconnecting stream client.
 *  - exponential backoff with jitter (0.5s, 1s, 2s ... capped), reset after a healthy connection
 *  - application heartbeat every 10s (Twelve Data protocol) and a stale-socket watchdog
 *  - re-subscribes on every connect; reports the outage window so the host can backfill
 * Every timer it creates is cleared by stop().
 */
export class FeedClient {
  private readonly o: Required<Omit<FeedClientOptions, 'onStatus' | 'onReconnect'>> & Pick<FeedClientOptions, 'onStatus' | 'onReconnect'>;
  private socket: SocketLike | null = null;
  private symbols: string[];
  private st: FeedClientStatus = { state: 'idle', attempt: 0, lastMessageAt: 0 };
  private heartbeat: unknown = null;
  private watchdog: unknown = null;
  private retry: unknown = null;
  private connectedOnce = false;
  private downSince = 0;
  private lastTickTime = 0;
  private readonly sequencer = new StampSequencer();

  constructor(opts: FeedClientOptions) {
    this.o = {
      socketFactory: (url: string) => new WebSocket(url) as unknown as SocketLike,
      timers: defaultTimers(),
      parse: parseTwelveData,
      heartbeatMs: 10_000,
      staleMs: 20_000,
      backoffBaseMs: 500,
      backoffMaxMs: 15_000,
      random: Math.random,
      sequenceStamps: true,
      ...opts,
    } as FeedClient['o'];
    this.symbols = [...opts.symbols];
  }

  get status(): FeedClientStatus {
    return { ...this.st };
  }

  start(): void {
    if (this.st.state !== 'idle' && this.st.state !== 'stopped') return;
    this.connect();
  }

  stop(): void {
    this.setState({ state: 'stopped' });
    this.clearTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(1000, 'client stop');
      } catch {
        /* ignore */
      }
    }
  }

  setSymbols(symbols: string[]): void {
    const old = this.symbols;
    this.symbols = [...symbols];
    // A rejection belonged to the previous subscription.
    if (this.st.error?.startsWith('rejected')) this.setState({ error: undefined });
    const s = this.socket;
    if (!s || s.readyState !== OPEN) return;
    const removed = old.filter((x) => !symbols.includes(x));
    const added = symbols.filter((x) => !old.includes(x));
    if (removed.length) s.send(JSON.stringify({ action: 'unsubscribe', params: { symbols: removed.join(',') } }));
    if (added.length) s.send(JSON.stringify({ action: 'subscribe', params: { symbols: added.join(',') } }));
  }

  /** Drop the current socket (or the pending retry) and connect again now: after a phone wakes, or on "refresh". */
  reconnectNow(): void {
    if (this.st.state === 'idle' || this.st.state === 'stopped') return;
    const s = this.socket;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      this.socket = null;
      try {
        s.close(4002, 'refresh');
      } catch {
        /* ignore */
      }
    }
    if (!this.downSince) this.downSince = this.o.timers.now();
    this.st.attempt = Math.max(1, this.st.attempt);
    this.connect();
  }

  /** Force-close the current socket as if the network dropped (demo + tests). */
  simulateDrop(): void {
    this.socket?.close(4000, 'simulated drop');
  }

  private setState(patch: Partial<FeedClientStatus>): void {
    this.st = { ...this.st, ...patch };
    this.o.onStatus?.(this.status);
  }

  private clearTimers(): void {
    const t = this.o.timers;
    if (this.heartbeat) t.clearInterval(this.heartbeat);
    if (this.watchdog) t.clearInterval(this.watchdog);
    if (this.retry) t.clearTimeout(this.retry);
    this.heartbeat = this.watchdog = this.retry = null;
  }

  private connect(): void {
    this.clearTimers();
    const url = typeof this.o.url === 'function' ? this.o.url() : this.o.url;
    this.setState({ state: this.st.attempt ? 'reconnecting' : 'connecting', retryAt: undefined });
    let s: SocketLike;
    try {
      s = this.o.socketFactory(url);
    } catch (err) {
      this.scheduleReconnect(String(err));
      return;
    }
    this.socket = s;
    s.onopen = () => {
      if (this.socket !== s) return;
      if (this.symbols.length) s.send(JSON.stringify({ action: 'subscribe', params: { symbols: this.symbols.join(',') } }));
      const t = this.o.timers;
      this.st.lastMessageAt = t.now();
      this.heartbeat = t.setInterval(() => {
        if (this.socket === s && s.readyState === OPEN) s.send(JSON.stringify({ action: 'heartbeat' }));
      }, this.o.heartbeatMs);
      this.watchdog = t.setInterval(() => {
        if (this.socket === s && t.now() - this.st.lastMessageAt > this.o.staleMs) {
          this.setState({ error: 'stale stream' });
          s.close(4001, 'stale');
          this.handleClose(s, 'stale stream');
        }
      }, 1000);
      const reconnected = this.connectedOnce;
      const downtimeMs = this.downSince ? t.now() - this.downSince : 0;
      this.connectedOnce = true;
      this.downSince = 0;
      this.setState({ state: 'open', attempt: 0, error: undefined });
      if (reconnected) this.o.onReconnect?.({ downtimeMs, since: this.lastTickTime });
    };
    s.onmessage = (ev) => {
      if (this.socket !== s) return;
      this.st.lastMessageAt = this.o.timers.now();
      const msg = this.o.parse(ev.data);
      if (!msg) return;
      if (msg.type === 'tick') {
        const raw = normalizeTime(msg.tick.time);
        if (!Number.isFinite(raw)) {
          this.o.onTick(msg.symbol, msg.tick); // let the engine count it as invalid
          return;
        }
        if (raw > this.lastTickTime) this.lastTickTime = raw;
        const tick: Tick = this.o.sequenceStamps
          ? { ...msg.tick, time: this.sequencer.sequence(msg.symbol, raw, this.o.timers.now()), id: msg.tick.id ?? `${raw}|${msg.tick.price}|${msg.tick.dayVolume ?? ''}` }
          : msg.tick;
        this.o.onTick(msg.symbol, tick);
      } else if (msg.type === 'status' && msg.fails.length) {
        this.setState({ error: `rejected: ${msg.fails.join(', ')}` });
      }
    };
    s.onerror = () => {
      /* onclose follows */
    };
    s.onclose = () => this.handleClose(s, 'connection closed');
  }

  private handleClose(s: SocketLike, reason: string): void {
    if (this.socket !== s) return;
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    this.socket = null;
    if (this.st.state === 'stopped') return;
    if (!this.downSince) this.downSince = this.o.timers.now();
    this.scheduleReconnect(reason);
  }

  private scheduleReconnect(reason: string): void {
    this.clearTimers();
    const attempt = this.st.attempt + 1;
    const base = Math.min(this.o.backoffMaxMs, this.o.backoffBaseMs * 2 ** (attempt - 1));
    const delay = Math.round(base * (0.7 + 0.6 * this.o.random()));
    this.setState({ state: 'reconnecting', attempt, retryAt: this.o.timers.now() + delay, error: reason });
    this.retry = this.o.timers.setTimeout(() => {
      this.retry = null;
      this.connect();
    }, delay);
  }
}
