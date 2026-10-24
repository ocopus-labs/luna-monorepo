import { describe, expect, it } from 'vitest';
import { canonicalJson } from '@ocopus/domain/browser';
import {
  createOutbox,
  OutboxCaptureError,
  rowCommand,
  type CaptureInput,
} from '../src/outbox/outbox';
import { createReplayer } from '../src/outbox/replayer';
import { syncIndicator } from '../src/outbox/indicator';
import { createOutboxStore } from '../src/outbox/store';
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
 * TAX-3 (§9 Q13): the outbox status carries the age of the oldest unsynced
 * command on a B2B (e-invoice) order; offline it warns from day 3 and
 * refuses new B2B sale commands from day 20. Nothing in the signed command
 * changes.
 */

const ACTOR = 'u-staff';
const GRANT = 'g-1';
const DAY = 86_400_000;
const B2B_ID = '0192f3a1-7c00-7abc-8def-0000000000c1';
const B2C_ID = '0192f3a1-7c00-7abc-8def-0000000000c2';

const serverOrder = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  orderNumber: 'ORD-1',
  orderType: 'dine_in',
  status: 'active',
  items: [
    {
      id: 'l-1',
      menuItemId: 'm-tea',
      name: 'Tea',
      quantity: 1,
      basePrice: 20,
      totalPrice: 20,
      status: 'pending',
      taxRate: 0,
    },
  ],
  pricing: {
    subtotal: 20,
    discountAmount: 0,
    serviceCharge: 0,
    taxRate: 0,
    taxAmount: 0,
    total: 20,
    taxContext: { mode: 'flat' },
  },
  paymentStatus: 'pending',
  balanceDue: 20,
  ...extra,
});

async function setup() {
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
  });
  const replayer = createReplayer({
    store,
    outbox,
    transport: modelTransport(new ModelServer(verify, {})),
    now: clock.now,
    random: () => 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  replayer.setOnline(false);
  return { store, outbox, replayer, clock };
}

const addItems = (orderId: string, grantId = GRANT): CaptureInput => ({
  kind: 'order.addItems',
  payload: { orderId, items: [{ menuItemId: 'm-water', quantity: 1 }] },
  actorUserId: ACTOR,
  grantId,
});

/** The replayer re-publishes its status on a pass; offline it stores nothing new. */
async function statusOf(r: Awaited<ReturnType<typeof setup>>) {
  await r.replayer.kick();
  // `kick` publishes after it resolves; let that read finish.
  await new Promise((done) => setTimeout(done, 25));
  return r.replayer.status.get();
}

describe('outbox: B2B e-invoice age (TAX-3)', () => {
  it('marks a server copy B2B from its e-invoice stamp, never from PII', async () => {
    const { outbox, store } = await setup();
    await outbox.applyServerOrder(serverOrder(B2B_ID, { einvoiceStatus: 'pending' }));
    await outbox.applyServerOrder(
      serverOrder(B2C_ID, { customerInfo: { name: 'X', gstin: '27AAPFU0939F1ZV' } }),
    );
    const b2b = await store.getOrder(BIZ, B2B_ID);
    const b2c = await store.getOrder(BIZ, B2C_ID);
    expect(JSON.parse(b2b!.server!).b2b).toBe(true);
    expect(JSON.parse(b2c!.server!).b2b).toBeUndefined();
    expect(b2c!.server).not.toContain('27AAPFU0939F1ZV');
  });

  it('status reports the oldest unsynced B2B command, ok → warn (day 3) → block (day 20)', async () => {
    const r = await setup();
    await r.outbox.applyServerOrder(serverOrder(B2B_ID, { einvoiceStatus: 'pending' }));
    await r.outbox.applyServerOrder(serverOrder(B2C_ID));
    const empty = await statusOf(r);
    expect(empty.oldestB2bPendingAt ?? null).toBeNull();
    expect(empty.einvoice ?? 'ok').toBe('ok');

    // A B2C command first: it doesn't count.
    await r.outbox.capture(addItems(B2C_ID));
    r.clock.advance(DAY);
    const b2bAt = r.clock.now();
    await r.outbox.capture(addItems(B2B_ID));
    let s = await statusOf(r);
    expect(s.oldestB2bPendingAt).toBe(b2bAt);
    expect(s.einvoice).toBe('ok');

    r.clock.advance(3 * DAY);
    s = await statusOf(r);
    expect(s.einvoice).toBe('warn');

    r.clock.advance(17 * DAY);
    s = await statusOf(r);
    expect(s.einvoice).toBe('block');
    r.replayer.dispose();
  });

  it('offline at day 20 refuses new B2B sale commands, but not payments, B2C sales, kitchen work, or online capture', async () => {
    const r = await setup();
    await r.outbox.applyServerOrder(serverOrder(B2B_ID, { einvoiceStatus: 'failed' }));
    await r.outbox.applyServerOrder(serverOrder(B2C_ID));
    await r.outbox.capture(addItems(B2B_ID));
    r.clock.advance(20 * DAY);

    const refused = r.outbox.capture({
      kind: 'order.discount',
      payload: { orderId: B2B_ID, type: 'fixed', value: 5 },
      actorUserId: ACTOR,
      grantId: GRANT,
    });
    await expect(refused).rejects.toBeInstanceOf(OutboxCaptureError);
    await expect(refused).rejects.toMatchObject({ code: 'OUTBOX_B2B_SYNC_OVERDUE' });
    await expect(r.outbox.capture(addItems(B2B_ID))).rejects.toMatchObject({
      code: 'OUTBOX_B2B_SYNC_OVERDUE',
    });
    // Nothing was stored for the refused ones.
    expect((await r.store.unfinished(BIZ, 10)).length).toBe(1);

    // Money already received is always recorded (the drawer must balance).
    await expect(
      r.outbox.capture({
        kind: 'payment.record',
        payload: { orderId: B2B_ID, amount: 25, method: 'cash', cashReceived: 25 },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).resolves.toBeTruthy();
    await expect(r.outbox.capture(addItems(B2C_ID))).resolves.toBeTruthy();
    await expect(
      r.outbox.capture({
        kind: 'order.kot',
        payload: { orderId: B2B_ID },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).resolves.toBeTruthy();
    await expect(r.outbox.capture(addItems(B2B_ID, 'online'))).resolves.toBeTruthy();
    r.replayer.dispose();
  });

  it('before day 20 a B2B sale is captured with an unchanged command envelope', async () => {
    const r = await setup();
    await r.outbox.applyServerOrder(serverOrder(B2B_ID, { b2b: true }));
    await r.outbox.capture(addItems(B2B_ID));
    r.clock.advance(19 * DAY);
    const res = await r.outbox.capture(addItems(B2B_ID));
    const row = (await r.store.unfinished(BIZ, 10)).find((x) => x.id === res.commandId)!;
    const cmd = rowCommand(row);
    expect(row.canonical).toBe(canonicalJson(cmd));
    expect(Object.keys(cmd).sort()).toEqual(
      [
        'v',
        'id',
        'businessId',
        'deviceId',
        'seq',
        'prevHash',
        'actorUserId',
        'capturedAt',
        'clock',
        'grantId',
        'menuRevision',
        'kind',
        'dependsOn',
        'payload',
        'sig',
      ].sort(),
    );
    expect(JSON.stringify(cmd)).not.toMatch(/b2b|einvoice/i);
    r.replayer.dispose();
  });
});

describe('sync indicator: B2B e-invoice line (TAX-3)', () => {
  const now = Date.parse('2026-10-24T10:00:00Z');
  const status = (einvoice: 'ok' | 'warn' | 'block', days: number) => ({
    state: { kind: 'idle' as const },
    pending: 1,
    stuck: 0,
    needsReview: 0,
    failed: 0,
    oldestPendingAt: now - days * DAY,
    lastSyncAt: null,
    cursor: null,
    oldestB2bPendingAt: now - days * DAY,
    einvoice,
  });

  it('adds a calm warning offline from day 3 and the pause at day 20; nothing online', () => {
    const warn = syncIndicator({ online: false, status: status('warn', 4), gate: null, now });
    expect(warn.tone).toBe('warning');
    expect(warn.detail).toContain('4 days');
    const block = syncIndicator({ online: false, status: status('block', 21), gate: null, now });
    expect(block.detail).toMatch(/paused/);
    expect(block.detail).toContain('20 days');
    const online = syncIndicator({ online: true, status: status('block', 21), gate: null, now });
    expect(online.detail ?? '').not.toMatch(/B2B/);
    const ok = syncIndicator({ online: false, status: status('ok', 1), gate: null, now });
    expect(ok.detail ?? '').not.toMatch(/B2B/);
  });
});
