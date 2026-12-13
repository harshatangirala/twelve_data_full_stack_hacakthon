/** Minimal typed event emitter. A throwing listener never breaks the update path; the error is kept. */
export class Emitter<E extends Record<string, unknown>> {
  private readonly map = new Map<keyof E, Set<(payload: never) => void>>();
  readonly errors: unknown[] = [];

  on<K extends keyof E>(key: K, fn: (payload: E[K]) => void): () => void {
    let set = this.map.get(key);
    if (!set) {
      set = new Set();
      this.map.set(key, set);
    }
    const f = fn as (payload: never) => void;
    set.add(f);
    return () => {
      set.delete(f);
    };
  }

  emit<K extends keyof E>(key: K, payload: E[K]): void {
    const set = this.map.get(key);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try {
        (fn as (p: E[K]) => void)(payload);
      } catch (err) {
        if (this.errors.length < 20) this.errors.push(err);
      }
    }
  }

  listenerCount(): number {
    let n = 0;
    for (const set of this.map.values()) n += set.size;
    return n;
  }

  clear(): void {
    this.map.clear();
  }
}
