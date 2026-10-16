import { offlineOutbox } from '$lib/offline/outbox.svelte';
import { hubLink } from './hub.svelte';

/**
 * Reads from the outlet hub's replica while it is authority (LAN-02,
 * offline-write-brief §10.4, §10.6): open orders, tables and the menu, as
 * the hub has them (the cloud can't be read). Fed by `GET /hub/v1/state`
 * once, then `/hub/v1/changes?since=` on every `replica` event, and the
 * orders the hub fans out (`hub` events) at once.
 *
 * Every order row is folded into this device's local projection too
 * (`offlineOutbox.adopt`), so the till's offline screens (open orders, the
 * order dialog, rounds, voids, KDS bumps) act on every till's orders, not
 * only its own. Rows are the server's order DTO shape, PII-free (the hub's
 * replica is the STAFF projection).
 *
 * When the hub hands back to the cloud the replica is dropped and the
 * screens read from the cloud again.
 */
type Row = { entity?: unknown; entityId?: unknown; op?: unknown; data?: unknown; hubSeq?: unknown };

const OPEN = (o: Record<string, unknown>) => o.status !== 'completed' && o.status !== 'cancelled';

class HubReplica {
  /** Reading from the hub (it is authority and this device reaches it). */
  active = $state(false);
  /** Orders by id (server DTO shape), open and closed. */
  orders = $state.raw<Readonly<Record<string, Record<string, unknown>>>>({});
  /** Tables by id (STAFF projection). */
  tables = $state.raw<Readonly<Record<string, Record<string, unknown>>>>({});
  /** The menu the hub prices with (STAFF projection), for a till without one. */
  menu = $state.raw<unknown>(null);
  /** Bumped on every change (screens re-derive). */
  version = $state(0);

  #businessId: string | null = null;
  #hubSeq = 0;
  #reading: Promise<void> | null = null;
  #again = false;
  #off: Array<() => void> = [];

  start(businessId: string): void {
    if (this.#businessId === businessId && this.#off.length) return;
    this.stop();
    this.#businessId = businessId;
    this.#off.push(
      hubLink.onChange(() => this.#follow()),
      hubLink.onEvent((event) => {
        if (!this.active) return;
        if (event.type === 'hub') this.#upsertOrder(event.data);
        else if (event.type === 'replica') void this.#read(false);
      }),
    );
    this.#follow();
  }

  stop(): void {
    for (const off of this.#off) off();
    this.#off = [];
    this.#businessId = null;
    this.#clear();
  }

  /** Open orders (server DTO shape), oldest first. */
  openOrders(): Record<string, unknown>[] {
    return Object.values(this.orders)
      .filter(OPEN)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  }

  /** Is a table taken by an open order on the hub? */
  tableTaken(tableId: string): boolean {
    return Object.values(this.orders).some((o) => OPEN(o) && o.tableId === tableId);
  }

  #clear(): void {
    this.active = false;
    this.orders = {};
    this.tables = {};
    this.menu = null;
    this.#hubSeq = 0;
    this.version += 1;
  }

  #follow(): void {
    const on = hubLink.hubAuthority && !!this.#businessId;
    if (on && !this.active) {
      this.active = true;
      void this.#read(true);
    } else if (!on && this.active) {
      this.#clear();
    }
  }

  #upsertOrder(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const o = data as Record<string, unknown>;
    if (typeof o.id !== 'string') return;
    this.orders = { ...this.orders, [o.id.toLowerCase()]: o };
    this.version += 1;
    void offlineOutbox.adopt(o);
  }

  #apply(rows: Row[]): void {
    const orders: Record<string, Record<string, unknown>> = { ...this.orders };
    const tables: Record<string, Record<string, unknown>> = { ...this.tables };
    const adopt: Record<string, unknown>[] = [];
    for (const row of rows) {
      const id = typeof row.entityId === 'string' ? row.entityId.toLowerCase() : null;
      if (!id) continue;
      const deleted = row.op === 'delete' || !row.data || typeof row.data !== 'object';
      if (row.entity === 'order') {
        if (deleted) delete orders[id];
        else {
          orders[id] = row.data as Record<string, unknown>;
          adopt.push(row.data as Record<string, unknown>);
        }
      } else if (row.entity === 'table') {
        if (deleted) delete tables[id];
        else tables[id] = row.data as Record<string, unknown>;
      }
      if (typeof row.hubSeq === 'number') this.#hubSeq = Math.max(this.#hubSeq, row.hubSeq);
    }
    this.orders = orders;
    this.tables = tables;
    this.version += 1;
    for (const o of adopt) void offlineOutbox.adopt(o);
  }

  /** One read at a time; a read asked for during one runs once after it. */
  async #read(full: boolean): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    const businessId = this.#businessId;
    if (!businessId) return;
    this.#reading = (async () => {
      try {
        if (full || this.#hubSeq === 0) {
          const state = (await hubLink.read(businessId, null)) as {
            rows?: Row[];
            hubSeq?: number;
            menu?: unknown;
          } | null;
          if (!state || !this.active) return;
          this.orders = {};
          this.tables = {};
          this.#apply(state.rows ?? []);
          if (typeof state.hubSeq === 'number') this.#hubSeq = state.hubSeq;
          this.menu = state.menu ?? null;
          return;
        }
        for (let page = 0; page < 20; page++) {
          const res = (await hubLink.read(businessId, this.#hubSeq)) as {
            rows?: Row[];
            hubSeq?: number;
            more?: boolean;
          } | null;
          if (!res || !this.active) return;
          this.#apply(res.rows ?? []);
          if (typeof res.hubSeq === 'number') this.#hubSeq = Math.max(this.#hubSeq, res.hubSeq);
          if (!res.more) break;
        }
      } catch {
        // The link dropped: the status event takes the till off the hub.
      }
    })().finally(() => {
      this.#reading = null;
      if (this.#again) {
        this.#again = false;
        void this.#read(false);
      }
    });
    return this.#reading;
  }
}

export const hubReplica = new HubReplica();
