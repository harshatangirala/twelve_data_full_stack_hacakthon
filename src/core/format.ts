import type { Time } from './types.ts';

export type TimeZoneMode = 'local' | 'UTC';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function formatPrice(p: number, precision: number): string {
  if (!Number.isFinite(p)) return '—';
  const s = Math.abs(p).toFixed(precision);
  const dot = s.indexOf('.');
  const int = dot < 0 ? s : s.slice(0, dot);
  const frac = dot < 0 ? '' : s.slice(dot);
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (p < 0 ? '−' : '') + grouped + frac;
}

export function formatSigned(p: number, precision: number): string {
  return (p > 0 ? '+' : p < 0 ? '−' : '') + formatPrice(Math.abs(p), precision);
}

export function formatPct(x: number, digits = 2): string {
  if (!Number.isFinite(x)) return '—';
  const v = x * 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(digits) + '%';
}

export function formatVolume(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return v.toFixed(a < 10 ? 2 : 0);
}

export function formatDuration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}m` : ''}`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24 ? ` ${h % 24}h` : ''}`;
}

/** mm:ss or h:mm:ss for countdowns and intrabar offsets. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** A Date whose UTC fields hold the wall-clock time in the chosen zone. */
export function wall(t: Time, tz: TimeZoneMode): Date {
  if (tz === 'UTC') return new Date(t);
  return new Date(t - new Date(t).getTimezoneOffset() * 60_000);
}

const p2 = (n: number): string => String(n).padStart(2, '0');

export function formatHM(t: Time, tz: TimeZoneMode): string {
  const w = wall(t, tz);
  return `${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}`;
}

export function formatHMS(t: Time, tz: TimeZoneMode): string {
  const w = wall(t, tz);
  return `${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}:${p2(w.getUTCSeconds())}`;
}

export function formatDayMonth(t: Time, tz: TimeZoneMode): string {
  const w = wall(t, tz);
  return `${w.getUTCDate()} ${MONTHS[w.getUTCMonth()]}`;
}

export function formatMonth(t: Time, tz: TimeZoneMode): string {
  return MONTHS[wall(t, tz).getUTCMonth()];
}

export function formatYear(t: Time, tz: TimeZoneMode): string {
  return String(wall(t, tz).getUTCFullYear());
}

/** Crosshair / tooltip time: "Sun 13 Dec '26 14:05", or without the clock for daily bars. */
export function formatFullTime(t: Time, tfMs: number, tz: TimeZoneMode): string {
  const w = wall(t, tz);
  const day = `${DAYS[w.getUTCDay()]} ${w.getUTCDate()} ${MONTHS[w.getUTCMonth()]} '${String(w.getUTCFullYear()).slice(2)}`;
  return tfMs >= 86_400_000 ? day : `${day}  ${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}`;
}
