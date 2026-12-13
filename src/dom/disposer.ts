/**
 * Every listener, observer, frame and timer the chart creates is registered here,
 * so destroy() can prove it leaves nothing behind.
 */
export class Disposer {
  private readonly fns: Array<() => void> = [];
  private done = false;

  get disposed(): boolean {
    return this.done;
  }

  get size(): number {
    return this.fns.length;
  }

  add(fn: () => void): void {
    if (this.done) {
      fn();
      return;
    }
    this.fns.push(fn);
  }

  listen(target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions | boolean): void {
    target.addEventListener(type, fn, opts);
    this.add(() => target.removeEventListener(type, fn, opts));
  }

  dispose(): void {
    if (this.done) return;
    this.done = true;
    for (let i = this.fns.length - 1; i >= 0; i--) {
      try {
        this.fns[i]();
      } catch {
        /* keep disposing the rest */
      }
    }
    this.fns.length = 0;
  }
}
