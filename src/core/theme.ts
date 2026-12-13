export interface Theme {
  background: string;
  grid: string;
  axisLine: string;
  text: string;
  textStrong: string;
  textMuted: string;
  up: string;
  down: string;
  upVolume: string;
  downVolume: string;
  crosshair: string;
  labelBg: string;
  labelText: string;
  accent: string;
  accentFill: string;
  gap: string;
  ok: string;
  warn: string;
  danger: string;
  sim: string;
  panelBg: string;
  panelBorder: string;
  watermark: string;
  palette: string[];
  fontFamily: string;
  monoFamily: string;
}

const FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

export const DARK: Theme = {
  background: '#0b0f17',
  grid: 'rgba(148,163,184,0.07)',
  axisLine: 'rgba(148,163,184,0.18)',
  text: '#8b96a8',
  textStrong: '#e6edf6',
  textMuted: '#5b6576',
  up: '#22c55e',
  down: '#f43f5e',
  upVolume: 'rgba(34,197,94,0.28)',
  downVolume: 'rgba(244,63,94,0.28)',
  crosshair: 'rgba(226,232,240,0.45)',
  labelBg: '#334155',
  labelText: '#f8fafc',
  accent: '#60a5fa',
  accentFill: 'rgba(96,165,250,0.10)',
  gap: '#f59e0b',
  ok: '#22c55e',
  warn: '#f59e0b',
  danger: '#f43f5e',
  sim: '#a78bfa',
  panelBg: 'rgba(15,20,32,0.94)',
  panelBorder: 'rgba(148,163,184,0.22)',
  watermark: 'rgba(148,163,184,0.05)',
  palette: ['#fbbf24', '#38bdf8', '#e879f9', '#34d399'],
  fontFamily: FONT,
  monoFamily: MONO,
};

export const LIGHT: Theme = {
  ...DARK,
  background: '#ffffff',
  grid: 'rgba(15,23,42,0.06)',
  axisLine: 'rgba(15,23,42,0.15)',
  text: '#5b6576',
  textStrong: '#0f172a',
  textMuted: '#94a3b8',
  up: '#16a34a',
  down: '#e11d48',
  upVolume: 'rgba(22,163,74,0.25)',
  downVolume: 'rgba(225,29,72,0.25)',
  crosshair: 'rgba(15,23,42,0.45)',
  labelBg: '#1e293b',
  accent: '#2563eb',
  accentFill: 'rgba(37,99,235,0.08)',
  panelBg: 'rgba(255,255,255,0.96)',
  panelBorder: 'rgba(15,23,42,0.15)',
  watermark: 'rgba(15,23,42,0.04)',
  palette: ['#d97706', '#0284c7', '#c026d3', '#059669'],
};

export function resolveTheme(t: 'dark' | 'light' | Partial<Theme> | undefined): Theme {
  if (t === 'light') return LIGHT;
  if (!t || t === 'dark') return DARK;
  return { ...DARK, ...t };
}
