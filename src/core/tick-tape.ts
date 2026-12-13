import type { Time } from './types.ts';

/**
 * Time-sorted store of recent raw ticks, used for intrabar inspection ("Bar X-ray").
 * Bounded: when full, the oldest quarter is dropped, so memory is capped in long sessions.
 * Late ticks are inserted in time order (rare, O(n) shift).
 */
export class TickTape {
  private t: Float64Array;
  private p: Float64Array;
  private n = 0;
  private readonly cap: number;
  /** Times of prices that arrived out of order (bounded): their arrival order is not the order stored here. */
  private lateTimes: number[] = [];

  constructor(capacity = 100_000) {
    this.cap = Math.max(16, capacity);
    const initial = Math.min(this.cap, 4096);
    this.t = new Float64Array(initial);
    this.p = new Float64Array(initial);
  }

  get length(): number {
    return this.n;
  }

  private upperBound(time: Time): number {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.t[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private lowerBound(time: Time): number {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.t[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  add(time: Time, price: number): void {
    if (this.n === this.t.length) {
      if (this.n >= this.cap) {
        const drop = this.cap >> 2;
        this.t.copyWithin(0, drop, this.n);
        this.p.copyWithin(0, drop, this.n);
        this.n -= drop;
      } else {
        const cap = Math.min(this.cap, this.t.length * 2);
        const t = new Float64Array(cap);
        const p = new Float64Array(cap);
        t.set(this.t.subarray(0, this.n));
        p.set(this.p.subarray(0, this.n));
        this.t = t;
        this.p = p;
      }
    }
    if (this.n === 0 || time >= this.t[this.n - 1]) {
      this.t[this.n] = time;
      this.p[this.n] = price;
      this.n++;
      return;
    }
    this.lateTimes.push(time);
    if (this.lateTimes.length > 512) this.lateTimes.shift();
    const i = this.upperBound(time);
    this.t.copyWithin(i + 1, i, this.n);
    this.p.copyWithin(i + 1, i, this.n);
    this.t[i] = time;
    this.p[i] = price;
    this.n++;
  }

  /** Copies of the ticks with from <= time < to, in time order. */
  range(from: Time, to: Time): { t: Float64Array; p: Float64Array; late: boolean } {
    const a = this.lowerBound(from);
    const b = this.lowerBound(to);
    return { t: this.t.slice(a, b), p: this.p.slice(a, b), late: this.lateTimes.some((x) => x >= from && x < to) };
  }

  clear(): void {
    this.n = 0;
    this.lateTimes = [];
  }
}
