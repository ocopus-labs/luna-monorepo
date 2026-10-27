import { describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  offlineCommandSigningInput,
  type OfflineCommand,
} from '@ocopus/domain/browser';
import { createHash } from 'node:crypto';
import {
  createOutbox,
  OutboxCaptureError,
  rowCommand,
  type CaptureInput,
} from '../src/outbox/outbox';
import { createReplayer } from '../src/outbox/replayer';
import { createOutboxStore } from '../src/outbox/store';
import { createEchoSuppressor } from '../src/outbox/echo';
import { uuidv7 } from '../src/outbox/ids';
import { createOutboxRuntime } from '../src/outbox/runtime';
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
  type ModelRule,
} from './outbox-helpers';

const ACTOR = 'u-staff';
const GRANT = 'g-1';

async function setup(rules: ModelRule = {}, chaos?: Parameters<typeof modelTransport>[1]) {
  const bridge = nodeBridge();
  const store = createOutboxStore(bridge, DEVICE);
  const { key, verify } = await deviceKeyPair();
  const clock = fakeClock();
  const timers = manualTimers(clock);
  const outbox = createOutbox({
    store,
    businessId: BIZ,
    deviceId: DEVICE,
    deviceKey: key,
    context: () => CTX,
    clock,
    refs: () => ({ deviceCode: 'AB', day: '2026-10-15' }),
  });
  const server = new ModelServer(verify, rules);
  const transport = modelTransport(server, chaos);
  const replayer = createReplayer({
    store,
    outbox,
    transport,
    now: clock.now,
    random: () => 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  return { bridge, store, key, verify, clock, timers, outbox, server, transport, replayer };
}

const create = (items = [{ menuItemId: 'm-tea', quantity: 2 }]): CaptureInput => ({
  kind: 'order.create',
  payload: { orderType: 'takeaway', items },
  actorUserId: ACTOR,
  grantId: GRANT,
});

describe('uuidv7', () => {
  it('is a version-7 RFC 9562 id that sorts by time', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 1000 }, () => uuidv7())).size).toBe(1000);
  });
});

describe('capture', () => {
  it('signs, chains and stores the canonical bytes with the projection in one transaction', async () => {
    const { store, outbox, verify } = await setup();
    const r1 = await outbox.capture(create());
    const r2 = await outbox.capture({
      kind: 'order.addItems',
      payload: { orderId: r1.orderId!, items: [{ menuItemId: 'm-water', quantity: 1 }] },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const rows = await store.unfinished(BIZ, 10);
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    const c1 = rowCommand(rows[0]!);
    const c2 = rowCommand(rows[1]!);
    // Canonical stored = canonical(command); the signature verifies with the device key.
    expect(rows[0]!.canonical).toBe(canonicalJson(c1));
    expect(await verify(offlineCommandSigningInput(c1), c1.sig)).toBe(true);
    // The chain: seq 1 has no parent; seq 2 cites seq 1's hash.
    const h1 = createHash('sha256').update(offlineCommandSigningInput(c1)).digest('hex');
    expect(c1.prevHash).toBe('');
    expect(c2.prevHash).toBe(h1);
    expect(rows[0]!.hash).toBe(h1);
    expect(await store.seq(DEVICE)).toEqual({ seq: 2, lastHash: rows[1]!.hash });
    // Client ids (W2) and the offline fields the server expects.
    const off = c1.payload.offline as Record<string, unknown>;
    expect(off.orderId).toBe(r1.orderId);
    expect(off.lineIds).toEqual(r1.lineIds);
    expect(off.capturedUnitPrices).toEqual([20]);
    expect(off.localRef).toBe('AB-0001');
    expect(off.callLabel).toBe('AB1');
    // OFF-05a: a random v4 tracking token (the provisional bill's link), on
    // the projection too; never time-ordered like the v7 ids.
    expect(off.trackingToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect((await outbox.order(r1.orderId!))!.order.trackingToken).toBe(off.trackingToken);
    expect(c1.payload.idempotencyKey).toBe(c1.id);
    expect(c1.payload.items).toEqual([
      { menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 20 },
    ]);
    expect(c1.menuRevision).toBe(7);
    // The round depends on the create; the projection shows both.
    expect(c2.dependsOn).toEqual([c1.id]);
    const view = await outbox.order(r1.orderId!);
    expect(view!.order.items.map((i) => i.id)).toEqual([...r1.lineIds, ...r2.lineIds]);
    expect(view!.pendingCount).toBe(2);
    expect(view!.order.pricing.subtotal).toBe(55);
    expect((await store.refs(BIZ, '2026-10-15')).nextRef).toBe(2);
  });

  it('computes §3.2 dependencies: void → its line’s round, payment → create + rounds, status → all', async () => {
    const { store, outbox } = await setup();
    const o = await outbox.capture(create());
    const round = await outbox.capture({
      kind: 'order.addItems',
      payload: { orderId: o.orderId!, items: [{ menuItemId: 'm-dosa', quantity: 1 }] },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const kot = await outbox.capture({
      kind: 'order.kot',
      payload: { orderId: o.orderId! },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const v = await outbox.capture({
      kind: 'order.voidItem',
      payload: { orderId: o.orderId!, itemId: round.lineIds[0]!, reason: 'wrong_item' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const pay = await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: o.orderId!, amount: 42, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const st = await outbox.capture({
      kind: 'order.status',
      payload: { orderId: o.orderId!, status: 'completed' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const byId = new Map((await store.unfinished(BIZ, 20)).map((r) => [r.id, rowCommand(r)]));
    expect(byId.get(kot.commandId)!.dependsOn).toEqual([o.commandId, round.commandId]);
    expect(byId.get(v.commandId)!.dependsOn).toEqual([round.commandId]);
    expect(byId.get(pay.commandId)!.dependsOn).toEqual([o.commandId, round.commandId]);
    expect(byId.get(st.commandId)!.dependsOn).toEqual([
      o.commandId,
      round.commandId,
      kot.commandId,
      v.commandId,
      pay.commandId,
    ]);
    expect((byId.get(pay.commandId)!.payload.offline as { paymentId: string }).paymentId).toBe(
      pay.paymentId,
    );
  });

  it('refuses customer data, online-only fields and offline non-cash tenders before storing anything', async () => {
    const { store, outbox } = await setup();
    await expect(
      outbox.capture({
        kind: 'order.create',
        payload: {
          orderType: 'dine_in',
          items: [{ menuItemId: 'm-tea', quantity: 1 }],
          customerInfo: { phone: '9' },
        } as never,
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_UNSUPPORTED' });
    await expect(
      outbox.capture({
        ...create(),
        payload: { orderType: 'delivery', items: [{ menuItemId: 'm-tea', quantity: 1 }] },
      } as CaptureInput),
    ).rejects.toMatchObject({ code: 'OUTBOX_UNSUPPORTED' });
    await expect(
      outbox.capture({
        ...create(),
        payload: {
          orderType: 'dine_in',
          items: [{ menuItemId: 'm-tea', quantity: 1, notes: 'x' }],
        } as never,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_PAYLOAD_INVALID' });
    await expect(
      outbox.capture(create([{ menuItemId: 'm-gone', quantity: 1 }])),
    ).rejects.toMatchObject({
      code: 'OUTBOX_ITEM_NOT_ON_MENU',
    });
    const o = await outbox.capture(create());
    // OFF-06: offline tenders are cash, card on a terminal and UPI only…
    await expect(
      outbox.capture({
        kind: 'payment.record',
        payload: { orderId: o.orderId!, amount: 10, method: 'wallet' },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_TENDER_UNAVAILABLE' });
    // RX-31: on account is never captured, offline or with an online grant.
    for (const grantId of [GRANT, 'online']) {
      await expect(
        outbox.capture({
          kind: 'payment.record',
          payload: { orderId: o.orderId!, amount: 10, method: 'on_account' },
          actorUserId: ACTOR,
          grantId,
        }),
      ).rejects.toMatchObject({ code: 'OUTBOX_ON_ACCOUNT_UNAVAILABLE' });
    }
    // RX-48: store credit and gift vouchers are never captured either.
    for (const grantId of [GRANT, 'online']) {
      for (const payload of [
        { orderId: o.orderId!, amount: 10, method: 'store_credit' },
        {
          orderId: o.orderId!,
          amount: 10,
          method: 'gift_voucher',
          voucherCode: 'ABCDE-FGHJK-MNPQ7',
        },
      ]) {
        await expect(
          outbox.capture({
            kind: 'payment.record',
            payload: payload as never,
            actorUserId: ACTOR,
            grantId,
          }),
        ).rejects.toMatchObject({ code: 'OUTBOX_STORED_VALUE_UNAVAILABLE' });
      }
    }
    // …a card needs its last 4 and approval code, never a full number…
    for (const extra of [
      {},
      { cardLast4: '4242' },
      { cardLast4: '4242424242424242', approvalCode: 'AB12' },
    ]) {
      await expect(
        outbox.capture({
          kind: 'payment.record',
          payload: { orderId: o.orderId!, amount: 10, method: 'card', ...extra },
          actorUserId: ACTOR,
          grantId: GRANT,
        }),
      ).rejects.toMatchObject({ code: 'OUTBOX_PAYLOAD_INVALID' });
    }
    // …and a UPI reference must look like one.
    await expect(
      outbox.capture({
        kind: 'payment.record',
        payload: { orderId: o.orderId!, amount: 10, method: 'upi', upiReference: 'abc' },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_PAYLOAD_INVALID' });
    // Online, another tender is the server's call (no terminal details).
    await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: o.orderId!, amount: 10, method: 'wallet' },
      actorUserId: ACTOR,
      grantId: 'online',
    });
    expect((await store.unfinished(BIZ, 10)).map((r) => r.kind)).toEqual([
      'order.create',
      'payment.record',
    ]);
    expect(await store.seq(DEVICE)).toMatchObject({ seq: 2 });
  });

  it('OFF-06: card and UPI offline carry only the terminal details; settles moves into the signed offline fields', async () => {
    const { store, outbox } = await setup();
    const o = await outbox.capture(create());
    await outbox.capture({
      kind: 'payment.record',
      payload: {
        orderId: o.orderId!,
        amount: 20,
        method: 'card',
        cardLast4: '4242',
        approvalCode: 'AB12CD',
      },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await outbox.capture({
      kind: 'payment.record',
      payload: {
        orderId: o.orderId!,
        amount: 22,
        method: 'upi',
        upiReference: '1234',
        settles: true,
      },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const rows = await store.unfinished(BIZ, 10);
    const card = rowCommand(rows[1]!);
    const upi = rowCommand(rows[2]!);
    expect(card.payload).toMatchObject({
      method: 'card',
      cardLast4: '4242',
      approvalCode: 'AB12CD',
    });
    expect(upi.payload).toMatchObject({ method: 'upi', upiReference: '1234' });
    expect(upi.payload).not.toHaveProperty('settles');
    expect((upi.payload.offline as Record<string, unknown>).settles).toBe(true);
    expect((card.payload.offline as Record<string, unknown>).settles).toBeUndefined();
  });

  it('a crash in the middle of the capture transaction stores nothing and reuses no seq', async () => {
    const { bridge, store, outbox } = await setup();
    await outbox.capture(create());
    const before = await store.seq(DEVICE);
    // A create runs 3 reads (refs.get, orders_local.get, seq.get), then one
    // batch: outbox.enqueue (4), seq.advance (5), refs.put (6), orders_local.put (7).
    // Kill it after each write in turn: nothing of it may survive.
    for (const at of [5, 6, 7]) {
      bridge.failAt(at);
      await expect(outbox.capture(create())).rejects.toThrow('injected');
      expect(await store.seq(DEVICE)).toEqual(before);
      expect(await store.unfinished(BIZ, 10)).toHaveLength(1);
      expect(await store.listOpenOrders(BIZ)).toHaveLength(1);
      expect((await store.refs(BIZ, '2026-10-15')).nextRef).toBe(2);
    }
    const r = await outbox.capture(create());
    expect(r.seq).toBe(2);
  });

  it('concurrent captures are serialised: one seq each, an unbroken chain', async () => {
    const { store, outbox, server, replayer } = await setup();
    const results = await Promise.all(Array.from({ length: 20 }, () => outbox.capture(create())));
    expect(results.map((r) => r.seq).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    await replayer.drain();
    expect(server.chainBroken).toBe(false);
    expect(await store.unfinished(BIZ, 50)).toHaveLength(0);
  });
});

describe('replayer', () => {
  it('sends in seq order, batches of at most 50, the stored bytes verbatim', async () => {
    const { store, outbox, server, transport, replayer } = await setup();
    for (let i = 0; i < 120; i++) await outbox.capture(create());
    const stored = (await store.unfinished(BIZ, 500)).map((r) => r.canonical);
    await replayer.drain();
    expect(transport.batches).toBe(3);
    expect(server.received.join(',')).toBe(stored.join(','));
    expect(server.seqsSeen).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    expect(server.chainBroken).toBe(false);
    expect(await store.unfinished(BIZ, 500)).toHaveLength(0);
    const s = replayer.status.get();
    expect(s).toMatchObject({ pending: 0, needsReview: 0, failed: 0, state: { kind: 'idle' } });
  });

  it('marks synced, writes server refs onto the projection, and a rejection goes to review', async () => {
    const { store, outbox, replayer } = await setup({
      reject: (c) => (c.kind === 'order.discount' ? 'ORDER_DISCOUNT_NOT_ALLOWED' : null),
    });
    const o = await outbox.capture(create());
    const d = await outbox.capture({
      kind: 'order.discount',
      payload: { orderId: o.orderId!, type: 'percentage', value: 10 },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    expect((await outbox.order(o.orderId!))!.order.pricing.discountAmount).toBe(4);
    await replayer.drain();
    const view = await outbox.order(o.orderId!);
    expect(view!.order.orderNumber).toBe('ORD-1');
    expect(view!.pendingCount).toBe(0);
    // The rejected discount no longer shows on the projection.
    expect(view!.order.pricing.discountAmount).toBe(0);
    const review = await outbox.review();
    expect(review).toEqual([
      expect.objectContaining({
        id: d.commandId,
        status: 'needs_review',
        code: 'ORDER_DISCOUNT_NOT_ALLOWED',
      }),
    ]);
    expect((await store.get(BIZ, o.commandId))!.status).toBe('synced');
    expect(replayer.status.get().needsReview).toBe(1);
  });

  it('a 401 pauses the whole outbox until resume()', async () => {
    let auth = false;
    const { outbox, server, replayer, store } = await setup({}, () => (auth ? 'ok' : 'http401'));
    await outbox.capture(create());
    await replayer.drain();
    expect(replayer.status.get().state).toEqual({ kind: 'paused', reason: 'unauthorized' });
    await outbox.capture(create());
    await replayer.kick();
    expect(server.stored.size).toBe(0);
    auth = true;
    replayer.resume();
    await replayer.drain();
    expect(server.stored.size).toBe(2);
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
  });

  it('a revoked device stops; 426 pauses; the outbox keeps every row', async () => {
    const { outbox, replayer, store } = await setup();
    await outbox.capture(create());
    const revoked = createReplayer({
      store,
      outbox,
      transport: { send: async () => ({ status: 403, body: { code: 'DEVICE_REVOKED' } }) },
    });
    await revoked.drain();
    expect(revoked.status.get().state).toEqual({ kind: 'stopped', reason: 'device_revoked' });
    revoked.resume();
    expect(revoked.status.get().state.kind).toBe('stopped');
    revoked.dispose();
    const old = createReplayer({
      store,
      outbox,
      transport: { send: async () => ({ status: 426, body: {} }) },
    });
    await old.drain();
    expect(old.status.get().state).toEqual({ kind: 'paused', reason: 'client_too_old' });
    old.dispose();
    replayer.dispose();
    expect(await store.unfinished(BIZ, 10)).toHaveLength(1);
  });

  it('backs off 1 s → 60 s with jitter, shrinks to one command after two failed batches', async () => {
    let fail = 4;
    const sizes: number[] = [];
    const { outbox, server, replayer, clock, timers } = await setup({}, () =>
      fail-- > 0 ? 'http500' : 'ok',
    );
    const orig = server.handle.bind(server);
    server.handle = async (body: string) => {
      sizes.push((JSON.parse(body) as { commands: unknown[] }).commands.length);
      return orig(body);
    };
    for (let i = 0; i < 5; i++) await outbox.capture(create());
    const waits: number[] = [];
    await replayer.kick();
    for (let i = 0; i < 20 && replayer.status.get().state.kind === 'backoff'; i++) {
      const st = replayer.status.get().state as { until: number };
      waits.push(st.until - clock.now());
      clock.advance(st.until - clock.now());
      timers.fireDue(clock.now());
      await replayer.drain();
    }
    expect(waits).toEqual([1000, 1000, 2000, 4000]); // random() = 0.5 of 1, 2, 4, 8 s, floor 1 s
    // After two failed batches: one command per batch until one succeeds, then full batches.
    expect(sizes).toEqual([1, 4]);
    expect(server.stored.size).toBe(5);
  });

  it('deferred commands wait for their parent; a stuck parent holds only its own chain', async () => {
    const { outbox, server, replayer, store, clock, timers } = await setup({
      failures: (c) =>
        c.kind === 'order.create' && (c.payload.items as unknown[]).length === 2 ? 99 : 0,
    });
    const poison = await outbox.capture(
      create([
        { menuItemId: 'm-tea', quantity: 1 },
        { menuItemId: 'm-dosa', quantity: 1 },
      ]),
    );
    const child = await outbox.capture({
      kind: 'order.kot',
      payload: { orderId: poison.orderId! },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const other = await outbox.capture(create());
    for (let i = 0; i < 10; i++) {
      await replayer.drain();
      const st = replayer.status.get().state;
      if (st.kind !== 'backoff') break;
      clock.advance(st.until - clock.now());
      timers.fireDue(clock.now());
    }
    expect((await store.get(BIZ, poison.commandId))!.status).toBe('stuck');
    expect((await store.get(BIZ, child.commandId))!.status).toBe('pending');
    expect((await store.get(BIZ, child.commandId))!.lastCode).toBe('DEPENDENCY_PENDING');
    expect((await store.get(BIZ, other.commandId))!.status).toBe('synced');
    expect(server.chainBroken).toBe(false);
    expect(replayer.status.get()).toMatchObject({ stuck: 1, pending: 2 });
    // The hourly / start retry sends the stuck command again (still failing here).
    const sent = server.received.length;
    replayer.retryStuck();
    await replayer.drain();
    expect(server.received.length).toBeGreaterThan(sent);
  });

  it('a device-side bug (key reused) is failed, not review', async () => {
    const { outbox, replayer, store } = await setup({ reject: () => 'IDEMPOTENCY_KEY_REUSED' });
    const o = await outbox.capture(create());
    const onTelemetry = vi.fn();
    const r = createReplayer({
      store,
      outbox,
      transport: {
        send: async (_b, body) => {
          const ids = (JSON.parse(body) as { commands: { id: string }[] }).commands.map(
            (c) => c.id,
          );
          return {
            status: 200,
            body: {
              results: ids.map((id) => ({
                id,
                outcome: 'rejected',
                code: 'IDEMPOTENCY_KEY_REUSED',
              })),
              cursor: 'c',
            },
          };
        },
      },
      onTelemetry,
    });
    await r.drain();
    expect((await store.get(BIZ, o.commandId))!.status).toBe('failed');
    expect(onTelemetry).toHaveBeenCalledWith({
      type: 'failed',
      kind: 'order.create',
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    // Telemetry carries kind and code only: never the payload.
    expect(JSON.stringify(onTelemetry.mock.calls)).not.toContain('m-tea');
    r.dispose();
    replayer.dispose();
  });

  it('a lost response is resent and answered replayed: one effect per command', async () => {
    let n = 0;
    const { outbox, server, replayer, clock, timers, store } = await setup({}, () =>
      n++ === 0 ? 'lost' : 'ok',
    );
    for (let i = 0; i < 3; i++) await outbox.capture(create());
    await replayer.drain();
    const st = replayer.status.get().state as { until: number };
    clock.advance(st.until - clock.now());
    timers.fireDue(clock.now());
    await replayer.drain();
    expect([...server.effects.values()]).toEqual([1, 1, 1]);
    expect(server.received).toHaveLength(2);
    expect(server.received[0]).toBe(server.received[1]);
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
  });

  it('survives a restart mid-drain from the same database without duplicates', async () => {
    const shared = { db: null };
    const path = ':memory:';
    const b1 = nodeBridge(path, shared);
    const s1 = createOutboxStore(b1, DEVICE);
    const { key, verify } = await deviceKeyPair();
    const clock = fakeClock();
    const mk = (store: ReturnType<typeof createOutboxStore>) =>
      createOutbox({
        store,
        businessId: BIZ,
        deviceId: DEVICE,
        deviceKey: key,
        context: () => CTX,
        clock,
      });
    const ob1 = mk(s1);
    for (let i = 0; i < 30; i++) await ob1.capture(create());
    const server = new ModelServer(verify);
    // The app dies after the server applied the first batch but before the answer was stored.
    const killer = {
      async send(_b: string, body: string) {
        await server.handle(body);
        throw new Error('killed');
      },
    };
    const r1 = createReplayer({
      store: s1,
      outbox: ob1,
      transport: killer,
      maxBatch: 10,
      setTimer: () => 0,
      clearTimer: () => {},
    });
    await r1.kick();
    r1.dispose();
    expect(server.stored.size).toBe(10);
    // Restart: same file, new objects.
    const b2 = nodeBridge(path, shared);
    const s2 = createOutboxStore(b2, DEVICE);
    const ob2 = mk(s2);
    const r2 = createReplayer({
      store: s2,
      outbox: ob2,
      transport: modelTransport(server),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    await r2.drain();
    expect(server.stored.size).toBe(30);
    expect([...server.effects.values()].every((n) => n === 1)).toBe(true);
    expect(server.chainBroken).toBe(false);
    expect(await s2.unfinished(BIZ, 50)).toHaveLength(0);
    // Captures continue the chain after the restart.
    const next = await ob2.capture(create());
    expect(next.seq).toBe(31);
    r2.dispose();
  });

  it('shares a lock with the Android background drain: waits while it is held, releases after every pass', async () => {
    const { outbox, server, store, clock, timers, transport } = await setup();
    for (let i = 0; i < 3; i++) await outbox.capture(create());
    let holder: string | null = 'worker';
    const events: string[] = [];
    const lock = {
      async acquire() {
        if (holder && holder !== 'js') {
          events.push('busy');
          return false;
        }
        holder = 'js';
        events.push('acquire');
        return true;
      },
      async release() {
        if (holder === 'js') holder = null;
        events.push('release');
      },
    };
    const replayer = createReplayer({
      store,
      outbox,
      transport,
      now: clock.now,
      random: () => 0.5,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      lock,
    });
    await replayer.drain();
    // The worker holds it: nothing sent, a short retry, not a failure backoff.
    expect(server.received).toHaveLength(0);
    const st = replayer.status.get().state as { kind: string; reason: string; until: number };
    expect(st).toMatchObject({ kind: 'backoff', reason: 'busy' });
    expect(st.until - clock.now()).toBe(3_000);
    // The worker finished and let go.
    holder = null;
    clock.advance(3_000);
    timers.fireDue(clock.now());
    await replayer.drain();
    expect(server.received).toHaveLength(1);
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
    expect(events).toEqual(['busy', 'acquire', 'release', 'acquire', 'release']);
    expect(holder).toBeNull();
    // Released even when the pass throws (a local store failure).
    await outbox.capture(create());
    const broken = createReplayer({
      store: { ...store, unfinished: () => Promise.reject(new Error('disk')) },
      outbox,
      transport,
      now: clock.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      lock,
    });
    await broken.drain();
    expect(holder).toBeNull();
    broken.dispose();
    replayer.dispose();
  });

  it('applyServerOrder rebases pending commands on the server copy and keeps no PII', async () => {
    const { outbox, store } = await setup();
    const serverOrderId = '0192f3a1-7c00-7abc-8def-0000000000aa';
    await outbox.applyServerOrder({
      id: serverOrderId,
      orderNumber: 'ORD-9',
      orderType: 'dine_in',
      status: 'active',
      customerInfo: { name: 'Guest', phone: '9999999999' },
      trackingToken: 'secret',
      items: [
        {
          id: 'l-1',
          menuItemId: 'm-tea',
          name: 'Tea',
          quantity: 1,
          basePrice: 20,
          totalPrice: 20,
          status: 'pending',
          taxRate: 5,
        },
      ],
      pricing: {
        subtotal: 20,
        discountAmount: 0,
        serviceCharge: 0,
        taxRate: 5,
        taxAmount: 1,
        total: 21,
        taxContext: { mode: 'flat' },
      },
      paymentStatus: 'pending',
      balanceDue: 21,
    });
    await outbox.capture({
      kind: 'order.addItems',
      payload: { orderId: serverOrderId, items: [{ menuItemId: 'm-water', quantity: 1 }] },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const view = await outbox.order(serverOrderId);
    expect(view!.order.items).toHaveLength(2);
    expect(view!.order.orderNumber).toBe('ORD-9');
    expect(view!.hasServerCopy).toBe(true);
    const rec = await store.getOrder(BIZ, serverOrderId);
    for (const pii of ['9999999999', 'secret', 'Guest']) {
      expect(rec!.local).not.toContain(pii);
      expect(rec!.server).not.toContain(pii);
    }
    // A pre-outage order: the round depends on nothing local.
    const row = (await store.unfinished(BIZ, 5))[0]!;
    expect(rowCommand(row).dependsOn).toEqual([]);
  });

  it('runtime: capture sends at once (one path online), echoes of own writes are recognised', async () => {
    const bridge = nodeBridge();
    const { key, verify } = await deviceKeyPair();
    const server = new ModelServer(verify);
    const clock = fakeClock();
    const rt = createOutboxRuntime({
      bridge,
      businessId: BIZ,
      deviceId: DEVICE,
      deviceKey: key,
      transport: modelTransport(server),
      context: () => CTX,
      clock,
      replayer: { now: clock.now, setTimer: () => 0, clearTimer: () => {} },
    });
    const r = await rt.capture(create());
    await rt.replayer.drain();
    expect(server.stored.size).toBe(1);
    expect(rt.status.get().pending).toBe(0);
    const echo = {
      entity: 'order',
      entityId: r.orderId!,
      version: clock.now(),
      data: { status: 'active', paymentStatus: 'pending', balanceDue: 0, pricing: { total: 0 } },
    };
    expect(rt.echo.isEcho(echo)).toBe(true);
    // Another till's change (different figures) is not an echo.
    expect(rt.echo.isEcho({ ...echo, data: { ...echo.data, status: 'completed' } })).toBe(false);
    // Long after the batch: not ours.
    expect(rt.echo.isEcho({ ...echo, version: clock.now() + 60_000 })).toBe(false);
    expect(rt.echo.filter([echo, { entity: 'table', entityId: 't1' }])).toEqual([
      { entity: 'table', entityId: 't1' },
    ]);
    rt.dispose();
  });
});

describe('echo suppressor', () => {
  it('forgets after its TTL and ignores other entities and unknown orders', () => {
    let t = 1000;
    const e = createEchoSuppressor({ now: () => t, ttlMs: 10_000 });
    e.noteSynced({
      commandId: 'c',
      kind: 'order.create',
      orderId: 'o1',
      outcome: 'applied',
      sentAt: 1000,
      answeredAt: 1100,
    });
    expect(e.isEcho({ entity: 'order', entityId: 'o1', version: 1050 })).toBe(true);
    expect(e.isEcho({ entity: 'order', entityId: 'o2', version: 1050 })).toBe(false);
    expect(e.isEcho({ entity: 'table', entityId: 'o1', version: 1050 })).toBe(false);
    expect(e.isEcho({ id: 'o1', updatedAt: new Date(1050).toISOString() })).toBe(true);
    t = 20_000;
    expect(e.isEcho({ entity: 'order', entityId: 'o1', version: 1050 })).toBe(false);
  });
});

// Keep the helper types honest.
export type { OfflineCommand };

describe('review fixes (money path, PII, scoping)', () => {
  const serverOrder = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    orderNumber: 'ORD-7',
    orderType: 'dine_in',
    status: 'active',
    items: [
      {
        id: 'l-1',
        menuItemId: 'm-dosa',
        name: 'Dosa',
        quantity: 10,
        basePrice: 100,
        totalPrice: 1000,
        status: 'pending',
        taxRate: 0,
      },
    ],
    pricing: {
      subtotal: 1000,
      discountAmount: 0,
      serviceCharge: 0,
      taxRate: 0,
      taxAmount: 0,
      total: 1000,
      taxContext: { mode: 'flat' },
    },
    paymentStatus: 'pending',
    balanceDue: 1000,
    ...extra,
  });
  const ID = '0192f3a1-7c00-7abc-8def-0000000000bb';

  it('a pending payment already in the server copy (lost response) is counted once', async () => {
    const { outbox } = await setup();
    await outbox.applyServerOrder(serverOrder(ID, { payments: [] }));
    const pay = await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: ID, amount: 400, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    expect((await outbox.order(ID))!.order.balanceDue).toBe(600);
    // The server applied it; the answer was lost; a copy listing it arrives.
    await outbox.applyServerOrder(
      serverOrder(ID, {
        balanceDue: 600,
        paymentStatus: 'partial',
        payments: [{ id: pay.paymentId, gatewayPayload: { x: 1 } }],
      }),
    );
    const view = (await outbox.order(ID))!;
    expect(view.order.balanceDue).toBe(600);
    expect(view.order.amountPaid).toBe(400);
    expect(view.summary.moneyUncertain).toBeUndefined();
  });

  it('a synced payment stays counted while another command on the order is pending', async () => {
    const { outbox, replayer } = await setup();
    await outbox.applyServerOrder(serverOrder(ID, { payments: [] }));
    await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: ID, amount: 1000, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await replayer.drain();
    replayer.pause();
    await outbox.capture({
      kind: 'order.kot',
      payload: { orderId: ID },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const view = (await outbox.order(ID))!;
    expect(view.pendingCount).toBe(1);
    expect(view.order.balanceDue).toBe(0);
    replayer.dispose();
  });

  it('a feed copy without its payment list marks the balance uncertain instead of guessing', async () => {
    const { outbox } = await setup();
    await outbox.applyServerOrder(serverOrder(ID, { payments: [] }));
    await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: ID, amount: 400, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await outbox.applyServerOrder(serverOrder(ID)); // no `payments`: a change-feed row
    expect((await outbox.order(ID))!.summary.moneyUncertain).toBe(true);
  });

  it('a server copy of another business is ignored', async () => {
    const { outbox } = await setup();
    expect(await outbox.applyServerOrder(serverOrder(ID, { restaurantId: 'b-other' }))).toBeNull();
    expect(await outbox.order(ID)).toBeNull();
  });

  // FND-2: the tenant key is `businessId` on the wire; `restaurantId` is the
  // deprecated alias (older servers, saved copies). Either is honoured.
  it('reads the owner from businessId first, then restaurantId', async () => {
    const { outbox } = await setup();
    const businessId = BIZ;
    expect(await outbox.applyServerOrder(serverOrder(ID, { businessId: 'b-other' }))).toBeNull();
    expect(
      await outbox.applyServerOrder(
        serverOrder(ID, { businessId: 'b-other', restaurantId: businessId }),
      ),
    ).toBeNull();
    expect(await outbox.order(ID)).toBeNull();
    expect(
      await outbox.applyServerOrder(serverOrder(ID, { businessId, restaurantId: businessId })),
    ).not.toBeNull();
    const ID2 = '0192f3a1-7c00-7abc-8def-0000000000bc';
    expect(
      await outbox.applyServerOrder(serverOrder(ID2, { restaurantId: businessId })),
    ).not.toBeNull();
  });

  it('a stuck command (maybe committed) cannot be discarded; a rejected one can', async () => {
    const { outbox, store, replayer, clock, timers } = await setup({
      failures: (c) => (c.kind === 'payment.record' ? 99 : 0),
      reject: (c) => (c.kind === 'order.discount' ? 'ORDER_DISCOUNT_NOT_ALLOWED' : null),
    });
    const o = await outbox.capture(create());
    const pay = await outbox.capture({
      kind: 'payment.record',
      payload: { orderId: o.orderId!, amount: 40, method: 'cash' },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    const d = await outbox.capture({
      kind: 'order.discount',
      payload: { orderId: o.orderId!, type: 'fixed', value: 5 },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    for (let i = 0; i < 10; i++) {
      await replayer.drain();
      const st = replayer.status.get().state;
      if (st.kind !== 'backoff') break;
      clock.advance(st.until - clock.now());
      timers.fireDue(clock.now());
    }
    expect((await store.get(BIZ, pay.commandId))!.status).toBe('stuck');
    await outbox.discard(pay.commandId, { actorUserId: 'u-mgr', grantId: GRANT });
    expect((await store.get(BIZ, pay.commandId))!.status).toBe('stuck');
    await outbox.discard(d.commandId, { actorUserId: 'u-mgr', grantId: GRANT });
    expect((await store.get(BIZ, d.commandId))!.status).toBe('discarded');
    replayer.dispose();
  });

  it('the grant caps are checked at capture: no orders, or a tender not listed', async () => {
    const store = createOutboxStore(nodeBridge(), DEVICE);
    const { key } = await deviceKeyPair();
    const outbox = createOutbox({
      store,
      businessId: BIZ,
      deviceId: DEVICE,
      deviceKey: key,
      context: () => CTX,
      capsFor: (uid) =>
        uid === 'u-nobody' ? { orders: false, tenders: [] } : { orders: true, tenders: [] },
    });
    await expect(outbox.capture({ ...create(), actorUserId: 'u-nobody' })).rejects.toMatchObject({
      code: 'OUTBOX_NOT_ALLOWED',
    });
    const o = await outbox.capture(create());
    await expect(
      outbox.capture({
        kind: 'payment.record',
        payload: { orderId: o.orderId!, amount: 40, method: 'cash' },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_TENDER_UNAVAILABLE' });
  });

  it('nested customer fields, contact details in free text and unknown modifier keys never reach the store', async () => {
    const { outbox, store } = await setup();
    const items = [{ menuItemId: 'm-tea', quantity: 1 }];
    const bad = [
      {
        ...create(),
        payload: {
          orderType: 'takeaway',
          items,
          discount: { type: 'fixed', value: 5, customerPhone: '9876543210' },
        },
      },
      {
        ...create(),
        payload: { orderType: 'takeaway', items, discount: { type: 'percentage', value: 150 } },
      },
      {
        ...create(),
        payload: {
          orderType: 'takeaway',
          items: [
            {
              menuItemId: 'm-tea',
              quantity: 1,
              modifiers: { specialInstructions: 'call 98765 43210 when ready' },
            },
          ],
        },
      },
      {
        ...create(),
        payload: {
          orderType: 'takeaway',
          items: [{ menuItemId: 'm-tea', quantity: 1, modifiers: { guest: 'x' } }],
        },
      },
      { ...create(), payload: { orderType: 'Delivery', items } },
      {
        kind: 'order.voidItem',
        payload: { orderId: 'o', itemId: 'l', reason: 'other', note: 'guest a@b.in asked' },
        actorUserId: ACTOR,
        grantId: GRANT,
      },
      {
        kind: 'order.voidItem',
        payload: { orderId: 'o', itemId: 'l', reason: 'guest asked' },
        actorUserId: ACTOR,
        grantId: GRANT,
      },
      {
        kind: 'payment.record',
        payload: { orderId: 'o', amount: 100, method: 'cash', cashReceived: 50 },
        actorUserId: ACTOR,
        grantId: GRANT,
      },
    ] as unknown as CaptureInput[];
    for (const input of bad)
      await expect(outbox.capture(input)).rejects.toBeInstanceOf(OutboxCaptureError);
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
    expect(await store.seq(DEVICE)).toEqual({ seq: 0, lastHash: '' });
  });
});
