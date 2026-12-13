import type { HitRegion } from '../core/display-list.ts';
import type { Rect } from '../core/types.ts';
import type { Disposer } from './disposer.ts';

/** What the input layer may ask of the chart. Nothing here knows about pixels-to-price math. */
export interface InputTarget {
  regions(): { plot: Rect; priceAxis: Rect; timeAxis: Rect } | null;
  hits(): readonly HitRegion[];
  tap(id: HitRegion['id']): void;
  pan(dx: number, dy: number): void;
  zoom(x: number, factor: number): void;
  crosshair(x: number, y: number): void;
  clearCrosshair(): void;
  clearSelection(): void;
  select(x: number, y: number): void;
  measureStart(x: number, y: number): void;
  measureMove(x: number, y: number): void;
  measureEnd(): void;
  measureClear(): void;
  measureMode(): boolean;
  toggleMeasureMode(): void;
  priceScale(factor: number): void;
  priceReset(): void;
  goLive(): void;
  fit(): void;
  schedule(): void;
}

type Mode = 'none' | 'pan' | 'pending' | 'inspect' | 'measure' | 'price' | 'time' | 'pinch';

const inRect = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/**
 * Unified mouse / touch / pen input via Pointer Events.
 *  mouse: drag = pan, wheel = zoom at cursor, shift+drag = measure, drag axis = scale, dbl-click = reset
 *  touch: drag = pan, pinch = zoom, long-press = inspect (crosshair), tap = crosshair, measure via toggle
 *  keys:  arrows pan, +/- zoom, Home fit, End live, M measure mode, Esc clear
 */
export function attachInput(el: HTMLElement, t: InputTarget, d: Disposer, win: Window): void {
  const pointers = new Map<number, { x: number; y: number }>();
  let mode: Mode = 'none';
  let last = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let longPress = 0;
  let kinetic = 0;
  let velocity = 0;
  let lastMoveAt = 0;
  let pinchDist = 0;
  let pinchMid = 0;

  const local = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const stopKinetic = (): void => {
    if (kinetic) win.cancelAnimationFrame(kinetic);
    kinetic = 0;
  };
  const clearLongPress = (): void => {
    if (longPress) win.clearTimeout(longPress);
    longPress = 0;
  };
  d.add(stopKinetic);
  d.add(clearLongPress);

  const setCursor = (x: number, y: number): void => {
    const rg = t.regions();
    let c = 'crosshair';
    if (t.hits().some((h) => inRect(h, x, y))) c = 'pointer';
    else if (rg && inRect(rg.priceAxis, x, y)) c = 'ns-resize';
    else if (rg && inRect(rg.timeAxis, x, y)) c = 'ew-resize';
    if (mode === 'pan') c = 'grabbing';
    if (el.style.cursor !== c) el.style.cursor = c;
  };

  const pinchState = (): { dist: number; mid: number } => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: (a.x + b.x) / 2 };
  };

  d.listen(el, 'pointerdown', ((e: PointerEvent) => {
    const p = local(e);
    stopKinetic();
    pointers.set(e.pointerId, p);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events in tests */
    }
    el.focus({ preventScroll: true });
    if (pointers.size === 2) {
      clearLongPress();
      if (mode === 'measure') t.measureEnd();
      mode = 'pinch';
      const ps = pinchState();
      pinchDist = ps.dist;
      pinchMid = ps.mid;
      return;
    }
    if (pointers.size > 2) return;
    last = p;
    start = p;
    velocity = 0;
    lastMoveAt = e.timeStamp;
    const hit = t.hits().find((h) => inRect(h, p.x, p.y));
    if (hit) {
      t.tap(hit.id);
      mode = 'none';
      return;
    }
    const rg = t.regions();
    if (!rg) return;
    if (inRect(rg.priceAxis, p.x, p.y)) mode = 'price';
    else if (inRect(rg.timeAxis, p.x, p.y)) mode = 'time';
    else if ((e.pointerType === 'mouse' && e.shiftKey) || t.measureMode()) {
      mode = 'measure';
      t.measureStart(p.x, p.y);
      t.crosshair(p.x, p.y);
    } else if (e.pointerType === 'mouse') {
      if (e.button !== 0) return;
      mode = 'pan';
    } else {
      mode = 'pending';
      longPress = win.setTimeout(() => {
        longPress = 0;
        if (mode === 'pending') {
          mode = 'inspect';
          t.crosshair(last.x, last.y);
        }
      }, 320);
    }
    setCursor(p.x, p.y);
  }) as EventListener);

  d.listen(el, 'pointermove', ((e: PointerEvent) => {
    const p = local(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse') {
        const rg = t.regions();
        if (rg && inRect(rg.plot, p.x, p.y)) t.crosshair(p.x, p.y);
        else t.clearCrosshair();
        setCursor(p.x, p.y);
      }
      return;
    }
    pointers.set(e.pointerId, p);
    if (mode === 'pinch' && pointers.size === 2) {
      const ps = pinchState();
      if (pinchDist > 0 && ps.dist > 0) t.zoom(ps.mid, ps.dist / pinchDist);
      t.pan(ps.mid - pinchMid, 0);
      pinchDist = ps.dist;
      pinchMid = ps.mid;
      return;
    }
    const dx = p.x - last.x;
    const dy = p.y - last.y;
    switch (mode) {
      case 'pending':
        if (Math.hypot(p.x - start.x, p.y - start.y) > 8) {
          clearLongPress();
          mode = 'pan';
          t.pan(p.x - start.x, p.y - start.y);
        }
        break;
      case 'pan': {
        t.pan(dx, dy);
        const dt = Math.max(1, e.timeStamp - lastMoveAt);
        velocity = 0.8 * (dx / dt) + 0.2 * velocity;
        lastMoveAt = e.timeStamp;
        if (e.pointerType === 'mouse') t.crosshair(p.x, p.y);
        break;
      }
      case 'inspect':
        t.crosshair(p.x, p.y);
        break;
      case 'measure':
        t.measureMove(p.x, p.y);
        t.crosshair(p.x, p.y);
        break;
      case 'price':
        t.priceScale(Math.exp(dy * 0.006));
        break;
      case 'time': {
        const rg = t.regions();
        if (rg) t.zoom(rg.plot.w, Math.exp(dx * 0.008));
        break;
      }
      default:
        break;
    }
    last = p;
  }) as EventListener);

  const end = (e: PointerEvent): void => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try {
      el.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    clearLongPress();
    if (mode === 'pinch') {
      if (pointers.size === 0) mode = 'none';
      return;
    }
    if (pointers.size > 0) return;
    if (mode === 'measure') t.measureEnd();
    if (mode === 'pending' && e.type === 'pointerup') t.crosshair(start.x, start.y);
    // A click, tap or long-press release on the plot picks a bar; a drag does not.
    if (e.type === 'pointerup' && (mode === 'pan' || mode === 'pending' || mode === 'inspect')) {
      const p = local(e);
      const rg = t.regions();
      if (rg && inRect(rg.plot, p.x, p.y) && (mode === 'inspect' || Math.hypot(p.x - start.x, p.y - start.y) < 6)) t.select(p.x, p.y);
    }
    if (mode === 'pan' && e.type === 'pointerup' && Math.abs(velocity) > 0.25 && e.timeStamp - lastMoveAt < 60) {
      let prev = 0;
      const step = (ts: number): void => {
        const dt = prev ? Math.min(32, ts - prev) : 16;
        prev = ts;
        t.pan(velocity * dt, 0);
        velocity *= Math.pow(0.94, dt / 16);
        kinetic = Math.abs(velocity) > 0.02 ? win.requestAnimationFrame(step) : 0;
      };
      kinetic = win.requestAnimationFrame(step);
    }
    mode = 'none';
    setCursor(last.x, last.y);
  };
  d.listen(el, 'pointerup', end as EventListener);
  d.listen(el, 'pointercancel', end as EventListener);
  d.listen(el, 'pointerleave', ((e: PointerEvent) => {
    if (e.pointerType === 'mouse' && !pointers.size) t.clearCrosshair();
  }) as EventListener);

  d.listen(
    el,
    'wheel',
    ((e: WheelEvent) => {
      e.preventDefault();
      stopKinetic();
      const p = local(e);
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
      const dx = e.deltaX * scale;
      const dy = e.deltaY * scale;
      const rg = t.regions();
      if (rg && inRect(rg.priceAxis, p.x, p.y)) {
        t.priceScale(Math.exp(dy * 0.002));
        return;
      }
      if (Math.abs(dx) > Math.abs(dy)) {
        t.pan(-dx, 0);
        return;
      }
      t.zoom(p.x, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
    }) as EventListener,
    { passive: false },
  );

  d.listen(el, 'dblclick', ((e: MouseEvent) => {
    const p = local(e);
    const rg = t.regions();
    if (!rg) return;
    if (inRect(rg.priceAxis, p.x, p.y)) t.priceReset();
    else if (inRect(rg.timeAxis, p.x, p.y)) t.fit();
    else {
      t.priceReset();
      t.goLive();
    }
  }) as EventListener);

  d.listen(el, 'keydown', ((e: KeyboardEvent) => {
    const rg = t.regions();
    const w = rg ? rg.plot.w : 600;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        t.pan(w * 0.1, 0);
        break;
      case 'ArrowRight':
        t.pan(-w * 0.1, 0);
        break;
      case '+':
      case '=':
        t.zoom(w / 2, 1.25);
        break;
      case '-':
      case '_':
        t.zoom(w / 2, 0.8);
        break;
      case 'Home':
        t.fit();
        break;
      case 'End':
        t.goLive();
        break;
      case 'Escape':
        t.clearSelection();
        break;
      case 'm':
      case 'M':
        t.toggleMeasureMode();
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  }) as EventListener);

  d.listen(el, 'contextmenu', ((e: Event) => {
    if (mode !== 'none') e.preventDefault();
  }) as EventListener);
}
