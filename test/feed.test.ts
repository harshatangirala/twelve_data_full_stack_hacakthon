// Feed client (reconnect, backoff, resubscribe, cleanup), stamp sequencing and the chaos wrapper. No network, no real timers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FeedClient, StampSequencer, withChaos, parseTwelveData, type SocketLike, type Timers } from '../src/index.ts';
import type { Tick } from '../src/core/index.ts';

class FakeClock implements Timers {
  t = 1_000_000;
  private seq = 0;
  readonly tasks = new Map<number, { at: number; fn: () => void; every?: number }>();
  now = (): number => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown): void => void this.tasks.delete(id as number);
  setInterval = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.t + ms, fn, every: ms });
    return id;
  };
  clearInterval = (id: unknown): void => void this.tasks.delete(id as number);
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; every?: number }] | null = null;
      for (const e of this.tasks) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      const [id, task] = next;
      this.t = task.at;
      if (task.every) task.at += task.every;
      else this.tasks.delete(id);
      task.fn();
    }
    this.t = end;
  }
}

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  price(ts: number, price: number, symbol = 'BTC/USD'): void {
    this.onmessage?.({ data: JSON.stringify({ event: 'price', symbol, timestamp: ts, price }) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

function setup(extra: Partial<ConstructorParameters<typeof FeedClient>[0]> = {}) {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const ticks: Tick[] = [];
  const reconnects: Array<{ downtimeMs: number }> = [];
  const client = new FeedClient({
    url: 'ws://x/ws',
    symbols: ['BTC/USD'],
    timers: clock,
    random: () => 0.5,
    socketFactory: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    onTick: (_s, t) => ticks.push(t),
    onReconnect: (r) => reconnects.push(r),
    ...extra,
  });
  return { clock, sockets, ticks, reconnects, client };
}

test('subscribes on open and delivers ticks', () => {
  const { sockets, ticks, client } = setup();
  client.start();
  sockets[0].open();
  assert.match(sockets[0].sent[0], /"subscribe".*BTC\/USD/);
  sockets[0].price(1797153720, 48_000);
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].price, 48_000);
  client.stop();
});

test('reconnects with growing, capped backoff and reports the outage', () => {
  const { clock, sockets, reconnects, client } = setup();
  client.start();
  sockets[0].open();
  sockets[0].drop();
  const gaps: number[] = [];
  for (let k = 0; k < 8; k++) {
    const before = sockets.length;
    const t0 = clock.t;
    while (sockets.length === before) clock.advance(50);
    gaps.push(clock.t - t0);
    sockets.at(-1)!.drop(); // fails before opening
  }
  for (let i = 1; i < 5; i++) assert.ok(gaps[i] >= gaps[i - 1], `backoff grows: ${gaps}`);
  assert.ok(Math.max(...gaps) <= 15_000 * 1.3 + 50, 'capped');
  const s = sockets.at(-1)!;
  while (sockets.at(-1) === s) clock.advance(50);
  sockets.at(-1)!.open();
  assert.equal(reconnects.length, 1);
  assert.ok(reconnects[0].downtimeMs > 0);
  assert.match(sockets.at(-1)!.sent[0], /subscribe/, 'resubscribes after reconnect');
  client.stop();
});

test('a silent socket is detected as stale and replaced', () => {
  const { clock, sockets, client } = setup();
  client.start();
  sockets[0].open();
  clock.advance(25_000); // heartbeats are sent but nothing comes back
  assert.ok(sockets[0].sent.some((m) => m.includes('heartbeat')));
  assert.equal(sockets[0].readyState, 3, 'closed by the watchdog');
  clock.advance(2_000);
  assert.equal(sockets.length, 2);
  client.stop();
});

test('stop() clears every timer and socket', () => {
  const { clock, sockets, client } = setup();
  client.start();
  sockets[0].open();
  sockets[0].drop(); // a retry is pending
  client.stop();
  assert.equal(clock.tasks.size, 0, 'no timers left');
  clock.advance(60_000);
  assert.equal(sockets.length, 1, 'no reconnect after stop');
});

test('setSymbols swaps subscriptions on the live socket', () => {
  const { sockets, client } = setup();
  client.start();
  sockets[0].open();
  client.setSymbols(['ETH/USD']);
  const sent = sockets[0].sent.join('\n');
  assert.match(sent, /unsubscribe.*BTC\/USD/);
  assert.match(sent, /subscribe.*ETH\/USD/);
  client.stop();
});

test('minute-coarse stamps are ordered by arrival without leaving the minute', () => {
  const seq = new StampSequencer();
  const stamp = Date.UTC(2026, 11, 13, 9, 22);
  const a = seq.sequence('X', stamp, 5_000);
  const b = seq.sequence('X', stamp, 6_200);
  const c = seq.sequence('X', stamp, 6_200);
  const late = seq.sequence('X', stamp - 60_000, 7_000);
  const d = seq.sequence('X', stamp, 500_000); // arrival far later: capped inside the stamped minute
  const next = seq.sequence('X', stamp + 60_000, 500_100);
  assert.equal(a, stamp);
  assert.equal(b, stamp + 1_200);
  assert.equal(c, stamp + 1_201, 'strictly increasing');
  assert.equal(late, stamp - 60_000, 'late frames keep their raw stamp');
  assert.equal(d, stamp + 59_999);
  assert.equal(next, stamp + 60_000);
});

test('feed client keeps the raw identity so exact re-sends still dedupe', () => {
  const { sockets, ticks, clock, client } = setup();
  client.start();
  sockets[0].open();
  sockets[0].price(1797153720, 1);
  clock.advance(700);
  sockets[0].price(1797153720, 1);
  assert.notEqual(ticks[0].time, ticks[1].time, 'sequenced times differ');
  assert.equal(ticks[0].id, ticks[1].id, 'identity is the same');
  client.stop();
});

test('chaos wrapper: duplicates, holds and releases late in reverse, drops, kills', () => {
  const clock = new FakeClock();
  let sock: FakeSocket | null = null;
  const { factory, controls } = withChaos((u) => (sock = new FakeSocket(u)), clock);
  const got: number[] = [];
  const s = factory('ws://x');
  s.onmessage = (ev) => {
    const m = parseTwelveData(ev.data);
    if (m?.type === 'tick') got.push(m.tick.price);
  };
  const real = sock as unknown as FakeSocket;
  controls.duplicateBurst(2);
  real.price(1, 1);
  real.price(2, 2);
  real.price(3, 3);
  assert.deepEqual(got, [1, 1, 2, 2, 3]);
  got.length = 0;
  controls.outOfOrder(3, 1000);
  real.price(4, 4);
  real.price(5, 5);
  real.price(6, 6);
  real.price(7, 7);
  assert.deepEqual(got, [7]);
  clock.advance(1000);
  assert.deepEqual(got, [7, 6, 5, 4]);
  controls.kill();
  assert.equal(real.readyState, 3);
  assert.equal(controls.stats.kills, 1);
  controls.dispose();
});
