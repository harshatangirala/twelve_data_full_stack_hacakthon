/**
 * Thin production server. Keeps the Twelve Data API key on the server (read from .env), and:
 *   GET  /api/history  -> Twelve Data time_series, normalised to {time, open, high, low, close, volume}[] ascending, cached
 *   WS   /ws           -> one shared upstream Twelve Data price stream, fanned out per symbol (same protocol as Twelve Data)
 *   GET  /api/health   -> upstream state for the demo HUD
 *   GET  /*            -> static files from site/
 * The charting library never talks to this server directly; the demo app does.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket as WsClient } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const PORT = Number(process.env.PORT ?? 8787);

function loadEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...loadEnv(process.env.ENV_FILE ?? path.join(ROOT, '.env')), ...process.env };
const API_KEY = env.TWELVEDATA_API_KEY ?? '';
if (!API_KEY) {
  console.error('TWELVEDATA_API_KEY missing: put it in .env (see .env.example)');
  process.exit(1);
}

const TD_REST = 'https://api.twelvedata.com';
const TD_WS = 'wss://ws.twelvedata.com/v1/quotes/price';
const INTERVALS: Record<string, string> = { '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1D': '1day' };
const SYMBOL_RE = /^[A-Za-z0-9./:_-]{1,24}$/;

// ------------------------------------------------------------------------------------------ history

interface OutBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

const cache = new Map<string, { at: number; ttl: number; bars: OutBar[] }>();
const inflight = new Map<string, Promise<OutBar[]>>();
let restCalls = 0;

// Credit protection: the key is ours, the URL is public. Per-client and global budgets per minute.
const PER_IP_PER_MIN = 90;
const UPSTREAM_PER_MIN = 300; // the plan allows 610 credits/min; keep half in reserve
const ipHits = new Map<string, { windowStart: number; n: number }>();
let upstreamWindow = { start: 0, n: 0 };
function allowIp(ip: string): boolean {
  const now = Date.now();
  const e = ipHits.get(ip);
  if (!e || now - e.windowStart >= 60_000) {
    ipHits.set(ip, { windowStart: now, n: 1 });
    if (ipHits.size > 10_000) ipHits.clear();
    return true;
  }
  return ++e.n <= PER_IP_PER_MIN;
}
function allowUpstream(): boolean {
  const now = Date.now();
  if (now - upstreamWindow.start >= 60_000) upstreamWindow = { start: now, n: 0 };
  return ++upstreamWindow.n <= UPSTREAM_PER_MIN;
}
const scrub = (msg: string): string => msg.split(API_KEY).join('***');

function utcStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function parseTdTime(s: string): number {
  const [date, time = '00:00:00'] = s.split(' ');
  const [Y, M, D] = date.split('-').map(Number);
  const [h, mi, se] = time.split(':').map(Number);
  return Date.UTC(Y, M - 1, D, h || 0, mi || 0, se || 0);
}

function history(symbol: string, tf: string, count: number, before: number | null, start: number | null): Promise<OutBar[]> {
  const key = `${symbol}|${tf}|${count}|${before ?? ''}|${start ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.bars);
  // Identical concurrent requests (many viewers opening the same chart) share one upstream call.
  let p = inflight.get(key);
  if (!p) {
    if (!allowUpstream()) return Promise.reject(new Error('server busy: upstream budget reached, retry shortly'));
    p = fetchHistory(key, symbol, tf, count, before, start).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

async function fetchHistory(key: string, symbol: string, tf: string, count: number, before: number | null, start: number | null): Promise<OutBar[]> {
  const q = new URLSearchParams({ symbol, interval: INTERVALS[tf], outputsize: String(count), timezone: 'UTC', order: 'asc', apikey: API_KEY });
  if (before) q.set('end_date', utcStamp(before - 1000));
  if (start) q.set('start_date', utcStamp(start));
  restCalls++;
  const res = await fetch(`${TD_REST}/time_series?${q}`);
  const j = (await res.json()) as { status?: string; message?: string; values?: Array<Record<string, string>> };
  if (j.status === 'error') {
    // "No data is available on the specified dates" means we reached the beginning of history.
    if (/no data/i.test(j.message ?? '')) return [];
    throw new Error(scrub(j.message ?? 'Twelve Data error'));
  }
  const bars = (j.values ?? []).map((v) => ({
    time: parseTdTime(v.datetime),
    open: Number(v.open),
    high: Number(v.high),
    low: Number(v.low),
    close: Number(v.close),
    volume: v.volume !== undefined ? Number(v.volume) : undefined,
  }));
  // Pages that end well in the past never change; anything touching the last hours may still settle.
  const settledPage = before !== null && before < Date.now() - 2 * 3_600_000;
  cache.set(key, { at: Date.now(), ttl: settledPage ? 10 * 60_000 : 5_000, bars });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return bars;
}

// ------------------------------------------------------------------------------------------ upstream stream

class Upstream {
  private ws: WebSocket | null = null;
  private readonly subs = new Map<string, Set<WsClient>>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  state: 'idle' | 'connecting' | 'open' | 'reconnecting' = 'idle';
  messages = 0;
  lastMessageAt = 0;

  /** Returns false when the shared upstream is at its symbol cap (the plan's WebSocket symbol allowance). */
  add(symbol: string, c: WsClient): boolean {
    let set = this.subs.get(symbol);
    const isNew = !set;
    if (isNew && this.subs.size >= 12) return false;
    if (!set) {
      set = new Set();
      this.subs.set(symbol, set);
    }
    set.add(c);
    if (this.state === 'idle') this.connect();
    else if (isNew && this.ws?.readyState === WebSocket.OPEN) this.send({ action: 'subscribe', params: { symbols: symbol } });
    return true;
  }

  remove(symbol: string, c: WsClient): void {
    const set = this.subs.get(symbol);
    if (!set) return;
    set.delete(c);
    if (set.size === 0) {
      this.subs.delete(symbol);
      if (this.ws?.readyState === WebSocket.OPEN) this.send({ action: 'unsubscribe', params: { symbols: symbol } });
    }
  }

  removeClient(c: WsClient): void {
    for (const sym of [...this.subs.keys()]) this.remove(sym, c);
  }

  symbols(): string[] {
    return [...this.subs.keys()];
  }

  private send(msg: unknown): void {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch {
      /* reconnect handles it */
    }
  }

  private connect(): void {
    this.state = this.attempt ? 'reconnecting' : 'connecting';
    const ws = new WebSocket(`${TD_WS}?apikey=${encodeURIComponent(API_KEY)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.state = 'open';
      this.attempt = 0;
      const syms = this.symbols();
      if (syms.length) this.send({ action: 'subscribe', params: { symbols: syms.join(',') } });
      this.heartbeat = setInterval(() => this.send({ action: 'heartbeat' }), 10_000);
      console.log(`[upstream] open, subscribed ${syms.join(',') || '-'}`);
    };
    ws.onmessage = (ev) => {
      this.messages++;
      this.lastMessageAt = Date.now();
      const raw = String(ev.data);
      if (!raw.includes('"event":"price"')) return;
      let symbol = '';
      try {
        symbol = (JSON.parse(raw) as { symbol?: string }).symbol ?? '';
      } catch {
        return;
      }
      const set = this.subs.get(symbol);
      if (!set) return;
      for (const c of set) if (c.readyState === c.OPEN) c.send(raw);
    };
    ws.onerror = () => {
      /* close follows */
    };
    ws.onclose = () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      if (this.ws !== ws) return;
      this.ws = null;
      this.attempt++;
      this.state = 'reconnecting';
      const delay = Math.min(15_000, 500 * 2 ** (this.attempt - 1)) * (0.7 + 0.6 * Math.random());
      console.log(`[upstream] closed, retry #${this.attempt} in ${Math.round(delay)}ms`);
      this.retry = setTimeout(() => this.connect(), delay);
    };
  }

  close(): void {
    if (this.retry) clearTimeout(this.retry);
    if (this.heartbeat) clearInterval(this.heartbeat);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}

const upstream = new Upstream();

// ------------------------------------------------------------------------------------------ http

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function clientIp(req: http.IncomingMessage): string {
  // Behind a tunnel or proxy the socket address is the proxy; prefer its forwarded header.
  const fwd = req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'];
  return (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0].trim() || req.socket.remoteAddress || '?';
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'SAMEORIGIN',
};

function json(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { ...SECURITY_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname === '/api/history') {
    const symbol = url.searchParams.get('symbol') ?? '';
    const tf = url.searchParams.get('tf') ?? '1m';
    const count = Math.min(5000, Math.max(1, Math.floor(Number(url.searchParams.get('count')) || 500)));
    const before = Number(url.searchParams.get('before')) || null;
    const start = Number(url.searchParams.get('start')) || null;
    if (!SYMBOL_RE.test(symbol) || !INTERVALS[tf]) return json(res, 400, { error: 'bad symbol or tf' });
    if (!allowIp(clientIp(req))) return json(res, 429, { error: 'too many requests' });
    try {
      return json(res, 200, { symbol, tf, bars: await history(symbol, tf, count, before, start) });
    } catch (err) {
      return json(res, 502, { error: scrub(String((err as Error).message ?? err)) });
    }
  }
  if (url.pathname === '/api/health') {
    return json(res, 200, { upstream: upstream.state, symbols: upstream.symbols(), messages: upstream.messages, lastMessageAt: upstream.lastMessageAt, clients: wss.clients.size, restCalls });
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(SITE, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(SITE)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

// ------------------------------------------------------------------------------------------ ws fan-out

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (!req.url?.startsWith('/ws')) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (c: WsClient) => {
  const mine = new Set<string>();
  c.on('message', (data) => {
    let msg: { action?: string; params?: { symbols?: string } };
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.action === 'heartbeat') {
      c.send(JSON.stringify({ event: 'heartbeat', status: 'ok' }));
      return;
    }
    const symbols = String(msg.params?.symbols ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const ok = symbols.filter((s) => SYMBOL_RE.test(s));
    const bad = symbols.filter((s) => !SYMBOL_RE.test(s));
    if (msg.action === 'subscribe') {
      const success: string[] = [];
      for (const s of ok) {
        // A client streams at most 5 symbols; the shared upstream at most 12.
        if ((mine.size >= 5 && !mine.has(s)) || !upstream.add(s, c)) {
          bad.push(s);
          continue;
        }
        mine.add(s);
        success.push(s);
      }
      c.send(JSON.stringify({ event: 'subscribe-status', status: bad.length ? 'error' : 'ok', success: success.map((symbol) => ({ symbol })), fails: bad.map((symbol) => ({ symbol })) }));
    } else if (msg.action === 'unsubscribe') {
      for (const s of ok) {
        mine.delete(s);
        upstream.remove(s, c);
      }
    }
  });
  c.on('close', () => upstream.removeClient(c));
  c.on('error', () => upstream.removeClient(c));
});

server.listen(PORT, () => console.log(`tickframe server on http://localhost:${PORT}  (key loaded from .env, never sent to browsers)`));

const shutdown = (): void => {
  upstream.close();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
