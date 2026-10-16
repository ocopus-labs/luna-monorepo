import { describe, expect, it } from 'vitest';
import { HUB_HELD_CODE, type OfflineCommand } from '@ocopus/domain/browser';
import { createOutbox, rowCommand, type CaptureInput } from '../src/outbox/outbox';
import { createReplayer } from '../src/outbox/replayer';
import { createOutboxStore } from '../src/outbox/store';
import { createHubFirstTransport } from '../src/outbox/transport';
import { syncIndicator } from '../src/outbox/indicator';
import type { OfflineWriteGate } from '../src/offline/gate';
import { nodeBridge } from './node-bridge';
import {
  BIZ,
  CTX,
  DEVICE,
  ModelServer,
  deviceKeyPair,
  fakeClock,
  manualTimers,
  modelTransport,
} from './outbox-helpers';

/**
 * LAN-02 (offline-write-brief §10.5): the till's side of the hub's authority.
 * An in-process hub model: while it is authority it holds every batch (202,
 * `held`) in its own outbox; online it relays to the model server (LAN-01);
 * when the cloud is back it drains what it held (with `via`) before it says
 * `cloud`. The till keeps every held command pending until the cloud answers
 * it, whichever path brings that answer.
 */
const ACTOR = 'u-staff';
const GRANT = 'g-1';

class HubModel {
  authority: 'cloud' | 'hub' | 'draining' = 'cloud';
  reachable = true;
  readonly held: string[] = [];
  constructor(private readonly server: ModelServer) {}

  async send(body: string): Promise<{ status: number; body: string }> {
    const ids = (JSON.parse(body) as { commands: Array<{ id: string }> }).commands.map((c) => c.id);
    if (this.authority !== 'cloud') {
      const inner = body.slice('{"commands":['.length, -2);
      for (const raw of splitCommands(inner)) {
        const id = (JSON.parse(raw) as { id: string }).id;
        if (!this.held.some((h) => (JSON.parse(h) as { id: string }).id === id)) this.held.push(raw);
      }
      return {
        status: 202,
        body: JSON.stringify({
          hub: { authority: this.authority, hubDeviceId: 'hub-1', queued: this.held.length },
          results: ids.map((id) => ({ id, outcome: 'held' })),
        }),
      };
    }
    const res = await this.server.handle(body);
    return { status: res.status, body: JSON.stringify(res.body) };
  }

  /** The cloud is back: drain in arrival order, then hand back. */
  async drain(): Promise<void> {
    this.authority = 'draining';
    while (this.held.length) {
      const batch = this.held.splice(0, 50);
      await this.server.handle(`{"commands":[${batch.join(',')}]}`);
    }
    this.authority = 'cloud';
  }
}

/** Split the joined canonical commands (top-level objects) apart. */
function splitCommands(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) out.push(inner.slice(start, i + 1));
    } else if (ch === ',' && depth === 0) start = i + 1;
  }
  return out;
}

async function setup() {
  const bridge = nodeBridge();
  const store = createOutboxStore(bridge, DEVICE);
  const { key, verify } = await deviceKeyPair();
  const clock = fakeClock();
  const timers = manualTimers(clock);
  const server = new ModelServer(verify);
  const hub = new HubModel(server);
  const state = { connected: true, labels: 0 };
  const outbox = createOutbox({
    store,
    businessId: BIZ,
    deviceId: DEVICE,
    deviceKey: key,
    context: () => CTX,
    clock,
    refs: () => ({ deviceCode: 'AB', day: '2026-10-17' }),
    hubCallLabel: async () =>
      state.connected && hub.authority !== 'cloud' ? `H${++state.labels}` : null,
  });
  const direct = modelTransport(server);
  const transport = createHubFirstTransport(
    { sender: () => (state.connected ? (b: string) => hub.send(b) : null) },
    direct,
    async () => true,
  );
  const replayer = createReplayer({
    store,
    outbox,
    transport,
    now: clock.now,
    random: () => 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    holdHeld: () => state.connected && hub.authority !== 'cloud',
  });
  return { store, outbox, server, hub, state, replayer, direct };
}

const create = (): CaptureInput => ({
  kind: 'order.create',
  payload: { orderType: 'dine_in', tableId: 't-1', tableNumber: '1', items: [{ menuItemId: 'm-tea', quantity: 2 }] },
  actorUserId: ACTOR,
  grantId: GRANT,
});

describe('LAN-02 — held by the hub while it is authority', () => {
  it('held commands stay pending, are not sent again, then reach the cloud once after the handback', async () => {
    const { store, outbox, server, hub, replayer } = await setup();
    hub.authority = 'hub';
    const o = await outbox.capture(create());
    const round = await outbox.capture({
      kind: 'order.addItems',
      payload: { orderId: o.orderId!, items: [{ menuItemId: 'm-water', quantity: 1 }] },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await replayer.drain();
    let rows = await store.unfinished(BIZ, 10);
    expect(rows.map((r) => [r.status, r.lastCode])).toEqual([
      ['pending', HUB_HELD_CODE],
      ['pending', HUB_HELD_CODE],
    ]);
    expect(server.stored.size).toBe(0);
    expect(hub.held).toHaveLength(2);
    expect(replayer.status.get().held).toBe(2);
    expect(replayer.status.get().pending).toBe(2);

    // A third command: only it goes to the hub (the others it already has).
    await outbox.capture({
      kind: 'order.kot',
      payload: { orderId: o.orderId! },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await replayer.drain();
    expect(hub.held).toHaveLength(3);
    rows = await store.unfinished(BIZ, 10);
    expect(rows.every((r) => r.lastCode === HUB_HELD_CODE)).toBe(true);

    // The cloud is back: the hub drains first (arrival order), hands back,
    // then the till sends its copies: every one `replayed`, applied once.
    await hub.drain();
    await replayer.drain();
    expect(await store.unfinished(BIZ, 10)).toEqual([]);
    expect([...server.effects.values()]).toEqual([1, 1, 1]);
    expect(server.chainBroken).toBe(false);
    expect((await outbox.order(o.orderId!))!.order.orderNumber).toBe('ORD-1');
    expect(round.lineIds).toHaveLength(1);
  });

  it('the hub is lost mid-outage: the till runs on its own and sends everything itself; the hub’s later drain is replayed', async () => {
    const { store, outbox, server, hub, state, replayer } = await setup();
    hub.authority = 'hub';
    const o = await outbox.capture(create());
    await replayer.drain();
    expect(hub.held).toHaveLength(1);
    // The hub dies: no link; the internet is still down.
    state.connected = false;
    replayer.setOnline(false);
    const own = await outbox.capture({
      kind: 'order.kot',
      payload: { orderId: o.orderId! },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    // A device label, not the hub's, while running on its own.
    const ownCreate = await outbox.capture(create());
    const label = (rowCommand((await store.unfinished(BIZ, 10)).at(-1)!).payload.offline as {
      callLabel?: string;
    }).callLabel;
    expect(label).toMatch(/^AB\d+$/);
    await replayer.drain();
    expect(server.stored.size).toBe(0);
    // The internet is back before the hub: the till drains directly, in seq order.
    replayer.setOnline(true);
    await replayer.drain();
    expect(await store.unfinished(BIZ, 10)).toEqual([]);
    expect(server.stored.size).toBe(3);
    // The hub returns and drains what it still held: replayed, nothing twice.
    await hub.drain();
    expect([...server.effects.values()]).toEqual([1, 1, 1]);
    expect(server.chainBroken).toBe(false);
    expect(own.orderId).toBe(o.orderId);
    expect(ownCreate.orderId).not.toBe(o.orderId);
  });

  it('under the hub an offline create takes the outlet label (H…); transfer and merge carry the hub id', async () => {
    const { store, outbox, hub, replayer } = await setup();
    hub.authority = 'hub';
    const a = await outbox.capture(create());
    const b = await outbox.capture(create());
    const cmds = (await store.unfinished(BIZ, 10)).map(rowCommand) as OfflineCommand[];
    expect(cmds.map((c) => (c.payload.offline as { callLabel?: string }).callLabel)).toEqual([
      'H1',
      'H2',
    ]);
    await outbox.capture({
      kind: 'order.transfer',
      payload: { orderId: b.orderId!, targetTableId: 't-2', targetTableNumber: '2', hub: 'hub-device-1' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const merged = await outbox.capture({
      kind: 'order.merge',
      payload: { orderId: a.orderId!, sourceOrderId: b.orderId!, hub: 'hub-device-1' },
      actorUserId: 'u-mgr',
      grantId: GRANT,
    });
    const all = (await store.unfinished(BIZ, 10)).map(rowCommand) as OfflineCommand[];
    const transfer = all.find((c) => c.kind === 'order.transfer')!;
    const merge = all.find((c) => c.kind === 'order.merge')!;
    expect(transfer.payload).toMatchObject({
      orderId: b.orderId,
      targetTableId: 't-2',
      offline: { hub: 'hub-device-1' },
    });
    expect(transfer.payload).not.toHaveProperty('hub');
    expect(merge.payload).toMatchObject({ sourceOrderId: b.orderId, offline: { hub: 'hub-device-1' } });
    // The merge waits for both orders' creates.
    expect(merge.dependsOn).toEqual(expect.arrayContaining([cmds[0]!.id, cmds[1]!.id]));
    // On this device the source is folded in and cancelled at once.
    expect(merged.order!.items).toHaveLength(2);
    const src = await outbox.order(b.orderId!);
    expect(src!.order.status).toBe('cancelled');
    expect(src!.order.mergedIntoOrderId).toBe(a.orderId);
    expect(src!.order.tableId).toBe('t-2');
    // Cash on the merged order waits for the merge at the server.
    await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: a.orderId!, amount: 40, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const pay = ((await store.unfinished(BIZ, 10)).map(rowCommand) as OfflineCommand[]).find(
      (c) => c.kind === 'payment.record',
    )!;
    expect(pay.dependsOn).toContain(merge.id);
    await replayer.drain();
    expect(hub.held).toHaveLength(5);
  });

  it('acting on another till’s order (from the hub replica) cites the commands that made it', async () => {
    const { store, outbox } = await setup();
    const orderId = '0192f3a1-7c00-7abc-8def-0d0000000009';
    const createCmd = '0192f3a1-7c00-7abc-8def-0c0000000001';
    const roundCmd = '0192f3a1-7c00-7abc-8def-0c0000000002';
    const line1 = '0192f3a1-7c00-7abc-8def-1e0000000001';
    const line2 = '0192f3a1-7c00-7abc-8def-1e0000000002';
    // The hub's copy of till B's order: two lines from two commands.
    await outbox.applyServerOrder({
      id: orderId,
      orderNumber: null,
      orderType: 'dine_in',
      status: 'active',
      items: [
        { id: line1, menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20, totalPrice: 20, status: 'pending' },
        { id: line2, menuItemId: 'm-tea', name: 'Tea', quantity: 1, basePrice: 20, totalPrice: 20, status: 'pending' },
      ],
      pricing: { subtotal: 40, discountAmount: 0, serviceCharge: 0, taxRate: 0, taxAmount: 0, total: 40, taxContext: { mode: 'flat' } },
      balanceDue: 40,
      payments: [],
      origin: { create: createCmd, lines: { [line1]: createCmd, [line2]: roundCmd } },
    });
    await outbox.capture({
      kind: 'order.addItems',
      payload: { orderId, items: [{ menuItemId: 'm-water', quantity: 1 }] },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await outbox.capture({
      kind: 'order.voidItem',
      payload: { orderId, itemId: line2, reason: 'customer_changed_mind' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const [round, voided] = (await store.unfinished(BIZ, 10)).map(rowCommand) as OfflineCommand[];
    // If the hub is lost and the tills reach the cloud themselves, the server
    // waits for till B's create (and its round) instead of refusing these.
    expect(round!.dependsOn).toEqual([createCmd]);
    expect(voided!.dependsOn).toEqual([roundCmd]);
  });

  it('refuses a transfer or merge without the hub id (never offered without a hub)', async () => {
    const { outbox } = await setup();
    const a = await outbox.capture(create());
    await expect(
      outbox.capture({
        kind: 'order.transfer',
        payload: { orderId: a.orderId!, targetTableId: 't-2' } as never,
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_UNSUPPORTED' });
  });
});

describe('LAN-02 indicator (§12.2)', () => {
  const gate = {
    ok: true,
    grantId: GRANT,
    staff: { uid: ACTOR },
    claims: { tz: 'Asia/Kolkata' },
    expiresAt: Date.parse('2026-10-20T08:30:00.000Z'),
    expiringSoon: false,
  } as unknown as OfflineWriteGate;
  const status = (pending: number) =>
    ({
      state: { kind: 'idle' },
      pending,
      stuck: 0,
      needsReview: 0,
      failed: 0,
      oldestPendingAt: null,
      lastSyncAt: null,
      cursor: null,
      held: pending,
    }) as const;

  it('says the kitchen is connected while the hub is authority', () => {
    const s = syncIndicator({ online: false, status: status(3), gate, hub: 'authority' });
    expect(s.state).toBe('offline-hub');
    expect(s.label).toBe('Offline — kitchen connected');
    expect(s.detail).toBe('3 waiting for the internet.');
  });

  it('says the kitchen link is lost when the hub can’t be reached offline', () => {
    const s = syncIndicator({ online: false, status: status(1), gate, hub: 'lost' });
    expect(s.state).toBe('offline-hub-lost');
    expect(s.label).toBe('Kitchen link lost · 1 to send');
    expect(s.detail).toMatch(/KOTs print at the till/);
  });

  it('online, or with offline billing stopped, the hub changes nothing', () => {
    expect(syncIndicator({ online: true, status: status(0), gate, hub: 'authority' }).state).toBe(
      'live',
    );
    const expired = { ok: false, reason: 'grant-expired', claims: {} } as unknown as OfflineWriteGate;
    expect(
      syncIndicator({ online: false, status: status(0), gate: expired, hub: 'authority' }).state,
    ).toBe('offline-stopped');
  });
});
