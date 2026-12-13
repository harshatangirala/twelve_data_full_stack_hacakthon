import type { Cmd } from '../core/display-list.ts';

export interface Fonts {
  ui: string;
  mono: string;
}

/**
 * Canvas 2D backend: interprets the core's display list.
 * Works in device pixels internally and snaps strokes/rects to the pixel grid so 1px lines stay crisp.
 */
export class CanvasLayer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private fonts: Fonts;
  private readonly widths = new Map<string, number>();

  constructor(doc: Document, fonts: Fonts) {
    this.fonts = fonts;
    const c = doc.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    Object.assign(c.style, { position: 'absolute', left: '0', top: '0', display: 'block' });
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('tickframe: Canvas 2D is not available');
    this.canvas = c;
    this.ctx = ctx;
  }

  setFonts(fonts: Fonts): void {
    this.fonts = fonts;
    this.widths.clear();
  }

  resize(w: number, h: number, dpr: number): void {
    this.dpr = dpr;
    const W = Math.max(1, Math.round(w * dpr));
    const H = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== W) this.canvas.width = W;
    if (this.canvas.height !== H) this.canvas.height = H;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  private font(size: number, weight = 400, mono = false): string {
    return `${weight} ${size}px ${mono ? this.fonts.mono : this.fonts.ui}`;
  }

  measure(text: string, size: number, weight = 400, mono = false): number {
    const key = `${size}|${weight}|${mono ? 1 : 0}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = this.font(size, weight, mono);
      w = this.ctx.measureText(text).width;
      if (this.widths.size > 4000) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }

  draw(cmds: readonly Cmd[]): void {
    const ctx = this.ctx;
    const d = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const c of cmds) {
      switch (c.k) {
        case 'fill':
          ctx.fillStyle = c.color;
          ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
          break;
        case 'rect': {
          const x0 = Math.round(c.x * d);
          const y0 = Math.round(c.y * d);
          const w = Math.max(1, Math.round((c.x + c.w) * d) - x0);
          const h = Math.max(1, Math.round((c.y + c.h) * d) - y0);
          ctx.fillStyle = c.color;
          if (c.radius) {
            ctx.beginPath();
            this.roundRect(x0, y0, w, h, c.radius * d);
            ctx.fill();
            if (c.stroke) {
              ctx.strokeStyle = c.stroke;
              ctx.lineWidth = Math.max(1, Math.round(d));
              ctx.setLineDash([]);
              ctx.stroke();
            }
          } else {
            ctx.fillRect(x0, y0, w, h);
            if (c.stroke) {
              ctx.strokeStyle = c.stroke;
              ctx.lineWidth = 1;
              ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
            }
          }
          break;
        }
        case 'rects': {
          ctx.fillStyle = c.color;
          ctx.beginPath();
          const a = c.data;
          for (let i = 0; i < a.length; i += 4) {
            const x0 = Math.round(a[i] * d);
            const y0 = Math.round(a[i + 1] * d);
            const w = Math.max(1, Math.round((a[i] + a[i + 2]) * d) - x0);
            const h = Math.max(1, Math.round((a[i + 1] + a[i + 3]) * d) - y0);
            ctx.rect(x0, y0, w, h);
          }
          ctx.fill();
          break;
        }
        case 'segs': {
          const lw = Math.max(1, Math.round(c.width * d));
          const off = lw % 2 ? 0.5 : 0;
          ctx.lineWidth = lw;
          ctx.strokeStyle = c.color;
          ctx.lineCap = 'butt';
          ctx.setLineDash(c.dash ? c.dash.map((v) => v * d) : []);
          ctx.beginPath();
          const a = c.data;
          for (let i = 0; i < a.length; i += 4) {
            let x1 = a[i] * d;
            let y1 = a[i + 1] * d;
            let x2 = a[i + 2] * d;
            let y2 = a[i + 3] * d;
            if (x1 === x2) {
              x1 = x2 = Math.floor(x1 + 1e-6) + off;
              y1 = Math.round(y1);
              y2 = Math.round(y2);
            } else if (y1 === y2) {
              y1 = y2 = Math.floor(y1 + 1e-6) + off;
              x1 = Math.round(x1);
              x2 = Math.round(x2);
            }
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          break;
        }
        case 'poly': {
          const a = c.data;
          if (a.length < 4) break;
          ctx.beginPath();
          ctx.moveTo(a[0] * d, a[1] * d);
          for (let i = 2; i < a.length; i += 2) ctx.lineTo(a[i] * d, a[i + 1] * d);
          if (c.fill) {
            ctx.closePath();
            ctx.fillStyle = c.fill;
            ctx.fill();
          }
          if (c.width > 0) {
            ctx.lineWidth = c.width * d;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.strokeStyle = c.color;
            ctx.setLineDash(c.dash ? c.dash.map((v) => v * d) : []);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          break;
        }
        case 'circle':
          ctx.beginPath();
          ctx.arc(c.x * d, c.y * d, c.r * d, 0, Math.PI * 2);
          ctx.fillStyle = c.color;
          ctx.fill();
          if (c.stroke) {
            ctx.strokeStyle = c.stroke;
            ctx.lineWidth = d;
            ctx.stroke();
          }
          break;
        case 'text': {
          ctx.font = this.font(c.size * d, c.weight, c.mono);
          const align = c.align ?? 'left';
          const baseline = c.baseline ?? 'middle';
          ctx.textAlign = align;
          ctx.textBaseline = baseline;
          const x = c.x * d;
          const y = c.y * d;
          if (c.bg) {
            const w = ctx.measureText(c.text).width;
            const px = (c.padX ?? 4) * d;
            const py = (c.padY ?? 2) * d;
            const th = c.size * d;
            const bx = x - (align === 'center' ? w / 2 : align === 'right' ? w : 0) - px;
            const by = baseline === 'middle' ? y - th / 2 - py : baseline === 'top' ? y - py : y - th - py;
            ctx.fillStyle = c.bg;
            ctx.beginPath();
            this.roundRect(Math.round(bx), Math.round(by), Math.round(w + px * 2), Math.round(th + py * 2), (c.radius ?? 0) * d);
            ctx.fill();
          }
          ctx.fillStyle = c.color;
          ctx.fillText(c.text, x, y);
          break;
        }
        case 'clip':
          ctx.save();
          ctx.beginPath();
          ctx.rect(Math.round(c.x * d), Math.round(c.y * d), Math.round(c.w * d), Math.round(c.h * d));
          ctx.clip();
          break;
        case 'unclip':
          ctx.restore();
          break;
      }
    }
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
    if (r <= 0) {
      ctx.rect(x, y, w, h);
      return;
    }
    const rr = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  /** Release the backing store (matters on iOS Safari, which caps total canvas memory). */
  release(): void {
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.widths.clear();
  }
}
