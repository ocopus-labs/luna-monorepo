/**
 * A bounded, in-process memo with a per-entry lifetime and single-flight
 * (perf PR 2): concurrent misses for one key share one computation, and the
 * result is kept until `until` (or `ttlMs`). Plain class, no `@Injectable`
 * (src/lib).
 *
 * Process-local on purpose: entries never cross API instances, so whatever
 * a caller stores must either be harmless to serve stale for its lifetime
 * or carry its own validity (a version read from the shared cache, an
 * instant it stops being true). Keys must carry the tenant: a memo shared by
 * businesses is only safe when every key starts with the business id.
 */
export class TtlMemo<V> {
  private readonly entries = new Map<string, { value: V; until: number }>();
  private readonly inFlight = new Map<string, Promise<V>>();

  constructor(
    private readonly maxEntries = 5_000,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.until <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /** Keep `value` until the instant `until` (epoch ms). */
  set(key: string, value: V, until: number): void {
    if (!(until > this.now())) return;
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      // Oldest-inserted first (Map order); expired ones go first.
      const now = this.now();
      for (const [k, e] of this.entries) {
        if (e.until <= now) this.entries.delete(k);
      }
      if (this.entries.size >= this.maxEntries) {
        const oldest: string | undefined = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    }
    this.entries.delete(key);
    this.entries.set(key, { value, until });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Drop every key starting with `prefix` (a business's entries). */
  deletePrefix(prefix: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  /**
   * The cached value, else `compute()` once for all concurrent callers.
   * `until(value)` says how long the result may be kept (epoch ms; return 0
   * or a past instant to not keep it). A failed computation is not kept.
   */
  async remember(
    key: string,
    compute: () => Promise<V>,
    until: (value: V) => number,
  ): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const pending = this.inFlight.get(key);
    if (pending !== undefined) return pending;
    const run = (async () => {
      const value = await compute();
      this.set(key, value, until(value));
      return value;
    })();
    this.inFlight.set(key, run);
    try {
      return await run;
    } finally {
      if (this.inFlight.get(key) === run) this.inFlight.delete(key);
    }
  }
}
