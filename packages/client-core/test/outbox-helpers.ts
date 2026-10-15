import {
  offlineCommandShapeError,
  offlineCommandSigningInput,
  type OfflineCommand,
  type ReducerContext,
} from '@ocopus/domain/browser';
import { createHash } from 'node:crypto';
import { memoryDeviceKeyStore, type DeviceKey } from '../src/native/stores';
import type { SyncHttpResponse, SyncTransport } from '../src/outbox/replayer';

export const BIZ = 'b-1';
export const DEVICE = 'dev-1';

export const CTX: ReducerContext = {
  menu: {
    revision: 7,
    items: [
      { id: 'm-tea', name: 'Tea', price: 20 },
      { id: 'm-dosa', name: 'Dosa', price: 120 },
      { id: 'm-water', name: 'Water', price: 15, requiresKitchen: false },
    ],
  },
  tax: { mode: 'flat' },
  taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
};

/** A device P-256 key (WebCrypto, non-extractable) and its raw public key for the model server. */
export async function deviceKeyPair(): Promise<{
  key: DeviceKey;
  verify: (input: string, sig: string) => Promise<boolean>;
}> {
  const store = memoryDeviceKeyStore();
  const key = await store.create();
  const spki = Uint8Array.from(atob(key.publicKey), (c) => c.charCodeAt(0));
  const pub = await crypto.subtle.importKey(
    'spki',
    spki,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  return {
    key,
    async verify(input, sig) {
      const raw = Uint8Array.from(
        atob(sig.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (sig.length % 4)) % 4)),
        (c) => c.charCodeAt(0),
      );
      return crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pub,
        raw,
        new TextEncoder().encode(input),
      );
    },
  };
}

export function fakeClock(start = Date.parse('2026-10-15T10:00:00.000Z')) {
  let t = start;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
    status: () => ({ skewMs: 0, highWater: new Date(t).toISOString() }),
  };
}

/** Timers driven by hand (backoff, the hourly stuck retry). */
export function manualTimers(clock: { now(): number }) {
  const pending = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { at: clock.now() + ms, fn });
      return id;
    },
    clearTimer: (h: unknown) => {
      pending.delete(h as number);
    },
    /** The earliest pending timer's due time, or null. */
    nextAt(): number | null {
      let best: number | null = null;
      for (const p of pending.values()) if (best === null || p.at < best) best = p.at;
      return best;
    },
    /** Fire every timer due at or before now. */
    fireDue(now: number) {
      for (const [id, p] of [...pending]) {
        if (p.at <= now) {
          pending.delete(id);
          p.fn();
        }
      }
    },
    size: () => pending.size,
  };
}

// ── An in-process model of the OFF-03a server (brief §3.10) ──────────────

export interface ModelRule {
  /** Reject this command (a business rule), stored like the real server. */
  reject?: (cmd: OfflineCommand) => string | null;
  /** Fail (retry) this command this many times before applying it. */
  failures?: (cmd: OfflineCommand) => number;
}

interface Stored {
  hash: string;
  outcome: 'applied' | 'rejected';
  code?: string;
  refs?: Record<string, unknown>;
  seq: number;
  prevHash: string;
}

export class ModelServer {
  readonly stored = new Map<string, Stored>();
  /** Effects per command id (must end at exactly 1 for every applied command). */
  readonly effects = new Map<string, number>();
  /** Every command body the server received, in order (byte checks). */
  readonly received: string[] = [];
  readonly seqsSeen: number[] = [];
  head: { seq: number; hash: string } | null = null;
  chainBroken = false;
  private failed = new Map<string, number>();

  constructor(
    private readonly verify: (input: string, sig: string) => Promise<boolean>,
    private readonly rules: ModelRule = {},
  ) {}

  private chain(cmd: OfflineCommand, hash: string): void {
    const bySeq = [...this.stored.values()];
    if (bySeq.some((s) => s.seq === cmd.seq && s.hash !== hash)) {
      this.chainBroken = true;
      return;
    }
    if (!this.head) {
      if (!(cmd.seq === 1 && cmd.prevHash === '')) this.chainBroken = true;
      this.head = { seq: cmd.seq, hash };
      return;
    }
    if (cmd.seq === this.head.seq + 1) {
      if (cmd.prevHash !== this.head.hash) this.chainBroken = true;
      this.head = { seq: cmd.seq, hash };
      return;
    }
    if (cmd.seq > this.head.seq + 1) {
      this.chainBroken = true;
      this.head = { seq: cmd.seq, hash };
      return;
    }
    if (cmd.seq === this.head.seq && hash !== this.head.hash) this.chainBroken = true;
    const prev = bySeq.find((s) => s.seq === cmd.seq - 1);
    const next = bySeq.find((s) => s.seq === cmd.seq + 1);
    if (prev && prev.hash !== cmd.prevHash) this.chainBroken = true;
    if (next && next.prevHash !== hash) this.chainBroken = true;
  }

  async processOne(raw: unknown): Promise<Record<string, unknown>> {
    const id = (raw as { id?: string }).id ?? '';
    if (offlineCommandShapeError(raw))
      return { id, outcome: 'rejected', code: 'OFFLINE_COMMAND_INVALID' };
    const cmd = raw as OfflineCommand;
    if (cmd.businessId !== BIZ || cmd.deviceId !== DEVICE) {
      return { id, outcome: 'rejected', code: 'OFFLINE_SIGNATURE_INVALID' };
    }
    const input = offlineCommandSigningInput(cmd);
    if (!(await this.verify(input, cmd.sig)))
      return { id, outcome: 'rejected', code: 'OFFLINE_SIGNATURE_INVALID' };
    const hash = createHash('sha256').update(input, 'utf8').digest('hex');
    const prior = this.stored.get(cmd.id);
    if (prior) {
      if (prior.hash !== hash) return { id, outcome: 'rejected', code: 'OFFLINE_ID_CONFLICT' };
      return prior.outcome === 'rejected'
        ? { id, outcome: 'rejected', code: prior.code }
        : { id, outcome: 'replayed', refs: prior.refs };
    }
    this.seqsSeen.push(cmd.seq);
    this.chain(cmd, hash);
    const deps = cmd.dependsOn.map((d) => this.stored.get(d));
    if (deps.some((d) => d?.outcome === 'rejected')) {
      this.stored.set(cmd.id, {
        hash,
        outcome: 'rejected',
        code: 'DEPENDENCY_REJECTED',
        seq: cmd.seq,
        prevHash: cmd.prevHash,
      });
      return { id, outcome: 'rejected', code: 'DEPENDENCY_REJECTED' };
    }
    if (deps.some((d) => !d)) return { id, outcome: 'deferred', code: 'DEPENDENCY_PENDING' };
    const failures = this.rules.failures?.(cmd) ?? 0;
    const sofar = this.failed.get(cmd.id) ?? 0;
    if (sofar < failures) {
      this.failed.set(cmd.id, sofar + 1);
      return {
        id,
        outcome: 'retry',
        code: 'OFFLINE_COMMAND_FAILED',
        attempts: sofar + 1,
        ...(sofar + 1 >= 3 && { stuck: true }),
      };
    }
    const reject = this.rules.reject?.(cmd) ?? null;
    if (reject) {
      this.stored.set(cmd.id, {
        hash,
        outcome: 'rejected',
        code: reject,
        seq: cmd.seq,
        prevHash: cmd.prevHash,
      });
      return { id, outcome: 'rejected', code: reject, message: 'Refused by the model.' };
    }
    const orderId =
      cmd.kind === 'order.create'
        ? (cmd.payload.offline as { orderId: string }).orderId
        : (cmd.payload.orderId as string | undefined);
    const refs = {
      ...(orderId && { orderId }),
      ...(cmd.kind === 'order.create' && { orderNumber: `ORD-${cmd.seq}`, dailyNumber: cmd.seq }),
    };
    this.stored.set(cmd.id, {
      hash,
      outcome: 'applied',
      refs,
      seq: cmd.seq,
      prevHash: cmd.prevHash,
    });
    this.effects.set(cmd.id, (this.effects.get(cmd.id) ?? 0) + 1);
    return {
      id,
      outcome: 'applied',
      refs,
      server: { total: 0, balanceDue: 0, paymentStatus: 'pending', status: 'active' },
    };
  }

  async handle(body: string): Promise<SyncHttpResponse> {
    const parsed = JSON.parse(body) as { commands: unknown[] };
    if (
      !Array.isArray(parsed.commands) ||
      parsed.commands.length === 0 ||
      parsed.commands.length > 50
    ) {
      return { status: 400, body: { code: 'OFFLINE_BATCH_INVALID' } };
    }
    // Byte check: each command arrives exactly as the device stored it.
    const inner = body.slice('{"commands":['.length, -2);
    this.received.push(inner);
    const results = [];
    for (const raw of parsed.commands) results.push(await this.processOne(raw));
    return { status: 200, body: { results, cursor: `c${this.stored.size}` } };
  }
}

/** A transport to the model with scripted batch-level failures. */
export function modelTransport(
  server: ModelServer,
  chaos: () => 'ok' | 'network' | 'http500' | 'http401' | 'http429' | 'lost' = () => 'ok',
): SyncTransport & { batches: number } {
  const t = {
    batches: 0,
    async send(_biz: string, body: string): Promise<SyncHttpResponse> {
      t.batches += 1;
      const what = chaos();
      if (what === 'network') throw new TypeError('fetch failed');
      if (what === 'http500') return { status: 500, body: { code: 'INTERNAL' } };
      if (what === 'http401') return { status: 401, body: { code: 'UNAUTHORIZED' } };
      if (what === 'http429') return { status: 429, body: { code: 'RATE_LIMITED' } };
      const res = await server.handle(body);
      if (what === 'lost') throw new TypeError('connection reset after the server applied');
      return res;
    },
  };
  return t;
}
