/**
 * Provider timestamps can be coarser than the event rate. Twelve Data stamps crypto price frames to the
 * minute (every frame inside 09:22 carries 09:22:00), so the stamp alone cannot order events inside a bar.
 *
 * Rules (per symbol):
 *  - a newer stamp starts a new run: time = stamp (or just after the previous event if that is later, same minute);
 *  - an equal stamp is ordered by arrival: time = stamp + ms since that stamp was first seen, kept monotonic,
 *    and never leaves the stamped minute, so a frame can never land in the wrong bar;
 *  - an older stamp (late frame) keeps its raw stamp: inside its bar it can widen high/low but cannot
 *    claim to be the open or the close, because we do not know where in the minute it happened.
 * The raw provider identity (stamp|price|dayVolume) is returned as `id`, so exact re-sends still dedupe.
 */
export class StampSequencer {
  private readonly runs = new Map<string, { stamp: number; firstSeen: number; last: number }>();

  sequence(symbol: string, stampMs: number, arrivalMs: number): number {
    const run = this.runs.get(symbol);
    const cap = Math.floor(stampMs / 60_000) * 60_000 + 59_999;
    if (!run || stampMs > run.stamp) {
      const t = Math.min(cap, Math.max(stampMs, run ? run.last + 1 : stampMs));
      this.runs.set(symbol, { stamp: stampMs, firstSeen: arrivalMs, last: t });
      return t;
    }
    if (stampMs < run.stamp) return stampMs;
    const t = Math.min(cap, Math.max(stampMs + Math.max(0, arrivalMs - run.firstSeen), run.last + 1));
    run.last = t;
    return t;
  }

  reset(symbol?: string): void {
    if (symbol === undefined) this.runs.clear();
    else this.runs.delete(symbol);
  }
}
