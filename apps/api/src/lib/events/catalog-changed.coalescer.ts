import {
  CATALOG_CHANGE_SCOPES,
  CATALOG_CHANGED_COALESCE_MS,
  type CatalogChangeScope,
  type CatalogChangedPayload,
} from '@ocopus/domain';

interface Pending {
  revision: number;
  scopes: Set<CatalogChangeScope>;
  timer: unknown;
}

export interface CoalescerTimers {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

const realTimers: CoalescerTimers = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    // Never keep the process alive for a pending signal.
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * At most one `catalog:changed` per business per window (BE-READ-02): the
 * first write in a quiet period goes out at once; writes inside the window
 * fold into one trailing emit with the highest revision and the union of
 * scopes. A bulk import of 200 items is one or two signals, not 200.
 */
export class CatalogChangedCoalescer {
  private readonly lastSent = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly send: (payload: CatalogChangedPayload) => void,
    private readonly windowMs = CATALOG_CHANGED_COALESCE_MS,
    private readonly timers: CoalescerTimers = realTimers,
  ) {}

  push(
    businessId: string,
    revision: number,
    scopes: readonly CatalogChangeScope[],
  ): void {
    const queued = this.pending.get(businessId);
    if (queued) {
      queued.revision = Math.max(queued.revision, revision);
      for (const s of scopes) queued.scopes.add(s);
      return;
    }
    const now = this.timers.now();
    const last = this.lastSent.get(businessId);
    if (last === undefined || now - last >= this.windowMs) {
      this.emit(businessId, revision, new Set(scopes));
      return;
    }
    const entry: Pending = {
      revision,
      scopes: new Set(scopes),
      timer: null,
    };
    entry.timer = this.timers.setTimer(
      () => this.flush(businessId),
      this.windowMs - (now - last),
    );
    this.pending.set(businessId, entry);
  }

  /** Send a business's queued signal now (its timer fired). */
  flush(businessId: string): void {
    const queued = this.pending.get(businessId);
    if (!queued) return;
    this.pending.delete(businessId);
    this.emit(businessId, queued.revision, queued.scopes);
  }

  /** Shutdown: drop timers; queued signals are lost (clients refetch on focus). */
  dispose(): void {
    for (const p of this.pending.values()) this.timers.clearTimer(p.timer);
    this.pending.clear();
  }

  private emit(
    businessId: string,
    revision: number,
    scopes: ReadonlySet<CatalogChangeScope>,
  ): void {
    const ordered = CATALOG_CHANGE_SCOPES.filter((s) => scopes.has(s));
    if (!ordered.length) return;
    const now = this.timers.now();
    this.lastSent.set(businessId, now);
    // Forget quiet businesses so the map doesn't grow with every tenant ever seen.
    if (this.lastSent.size > 1000) {
      for (const [id, at] of this.lastSent) {
        if (now - at >= this.windowMs) this.lastSent.delete(id);
      }
    }
    this.send({ businessId, revision, scopes: ordered });
  }
}
