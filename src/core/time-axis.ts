import type { BarSeries } from './bar-series.ts';
import { formatDayMonth, formatHM, formatMonth, formatYear, wall, type TimeZoneMode } from './format.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FIXED_STEPS = [MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];
const MONTH_STEPS = [1, 3, 6, 12, 24, 60];

export interface TimeLabel {
  index: number;
  text: string;
  /** Day / month / year boundaries are drawn stronger. */
  major: boolean;
}

/**
 * Pick a calendar step whose labels are at least `minGapPx` apart, then label every bar that
 * starts a new step in wall-clock time. Labels sit on real bars, so they stay glued to candles
 * during pan and zoom (no sliding).
 */
export function timeLabels(s: BarSeries, from: number, to: number, spacing: number, tz: TimeZoneMode, minGapPx = 90): TimeLabel[] {
  const out: TimeLabel[] = [];
  if (from > to || s.length === 0) return out;
  const need = Math.max(s.tf, (minGapPx / spacing) * s.tf);
  const fixed = FIXED_STEPS.find((st) => st >= need);
  const months = fixed ? 0 : MONTH_STEPS.find((m) => m * 30 * DAY >= need) ?? 120;
  const key = (t: number): number => {
    const w = wall(t, tz);
    return fixed ? Math.floor(w.getTime() / fixed) : Math.floor((w.getUTCFullYear() * 12 + w.getUTCMonth()) / months);
  };
  let prevT = from > 0 ? s.t[from - 1] : NaN;
  let prevKey = Number.isNaN(prevT) ? NaN : key(prevT);
  let lastX = -Infinity;
  for (let i = from; i <= to; i++) {
    const t = s.t[i];
    const k = key(t);
    if (!Number.isNaN(prevKey) && k !== prevKey) {
      const x = i * spacing;
      if (x - lastX >= minGapPx * 0.75) {
        const w = wall(t, tz);
        const pw = wall(prevT, tz);
        let text: string;
        let major = true;
        if (w.getUTCFullYear() !== pw.getUTCFullYear()) text = formatYear(t, tz);
        else if (w.getUTCMonth() !== pw.getUTCMonth()) text = formatMonth(t, tz);
        else if (w.getUTCDate() !== pw.getUTCDate()) text = formatDayMonth(t, tz);
        else {
          text = formatHM(t, tz);
          major = false;
        }
        out.push({ index: i, text, major });
        lastX = x;
      }
    }
    prevKey = k;
    prevT = t;
  }
  return out;
}
