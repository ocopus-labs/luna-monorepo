// LAN-02 (offline-write-brief §10.4–§10.5): commands the outlet hub took
// while it was authority (the cloud unreachable from the hub for > 40 s),
// drained later in arrival order with `via`. Tills serialise through the hub,
// so they act on each other's orders, transfer and merge; the server
// re-validates everything at replay and dedupes by command id across every
// path: through the hub, sent directly by the till that captured it (after
// the handback, or after the hub died), and the hub draining a command the
// till already sent itself. On the in-memory money db, as the other sync
// specs, with real signatures.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/payment/razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 9)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { createHash, generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { Logger, NotFoundException } from '@nestjs/common';
import {
  hubApply,
  hubInvolvedOrders,
  localOrderFromHub,
  offlineCommandSigningInput,
  reducerContextFrom,
  type OfflineCommand,
  type OfflineCommandKind,
} from '@ocopus/domain';
import {
  BIZ,
  DEVICE,
  createSyncEnv,
  line,
  testUuid,
  type CmdOpts,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const HUB = 'hub-pc-0001';
const TILL_B = 'dev-2';
const KDS = 'kds-device-1';

type Row = Record<string, any>;

function edKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    spki: (publicKey as KeyObject)
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
    privateKey,
  };
}

/** Another shared device of the business with its own key, grant and chain. */
function addDevice(env: SyncEnv, id: string, mode = 'counter') {
  const key = edKey();
  env.side.devices.push({
    id,
    businessId: BIZ,
    kind: 'shared',
    mode,
    platform: 'windows',
    publicKey: key.spki,
    keyAlgorithm: 'ed25519',
    revokedAt: null,
  });
  const base = env.side.offlineGrants[0]!;
  const grantId = testUuid();
  env.side.offlineGrants.push({
    ...base,
    id: grantId,
    deviceId: id,
    claims: { ...base.claims, jti: grantId, sub: id, deviceCode: 'B' },
  });
  let seq = 0;
  let prevHash = '';
  return {
    id,
    cmd(
      kind: OfflineCommandKind,
      payload: Record<string, unknown>,
      o: CmdOpts = {},
    ): OfflineCommand {
      seq += 1;
      const unsigned: Omit<OfflineCommand, 'sig'> = {
        v: 1,
        id: o.id ?? testUuid(),
        businessId: BIZ,
        deviceId: id,
        seq,
        prevHash,
        actorUserId: o.actor ?? 'u-staff',
        capturedAt: (o.capturedAt ?? new Date()).toISOString(),
        clock: { skewMs: 0, highWater: new Date().toISOString() },
        grantId: o.grantId ?? grantId,
        menuRevision: o.menuRevision ?? env.menu.revision,
        kind,
        dependsOn: o.dependsOn ?? [],
        payload,
      };
      const input = offlineCommandSigningInput(unsigned);
      prevHash = createHash('sha256').update(input, 'utf8').digest('hex');
      return {
        ...unsigned,
        sig: sign(null, Buffer.from(input, 'utf8'), key.privateKey).toString(
          'base64url',
        ),
      } as OfflineCommand;
    },
  };
}

/** The outlet: till A (the env's device), till B, a KDS, the hub PC. */
function outlet(tables: Row[] = []) {
  const env = createSyncEnv({
    tables: [
      { id: 't-1', businessId: BIZ, tableNumber: 'T1', status: 'available' },
      { id: 't-2', businessId: BIZ, tableNumber: 'T2', status: 'available' },
      { id: 't-3', businessId: BIZ, tableNumber: 'T3', status: 'available' },
      ...tables,
    ],
  });
  const hubKey = edKey();
  env.side.devices.push({
    id: HUB,
    businessId: BIZ,
    kind: 'shared',
    mode: 'counter',
    platform: 'windows',
    publicKey: hubKey.spki,
    keyAlgorithm: 'ed25519',
    isHub: true,
    revokedAt: null,
  });
  // The manager made it the hub yesterday (the audit trail the sync path reads).
  env.db.auditLogs.push({
    businessId: BIZ,
    action: 'device.hub_designated',
    resource: 'device',
    resourceId: HUB,
    createdAt: new Date(Date.now() - 86_400_000),
  });
  // The env's own till is a Windows counter too.
  Object.assign(
    env.side.devices.find((d) => d.id === DEVICE)!,
    {
      platform: 'windows',
    },
  );
  const tillB = addDevice(env, TILL_B);
  const kds = addDevice(env, KDS, 'kitchen');
  // The table service the transfer uses (seating itself is the order tx).
  const client: any = (env.orders as any).prisma;
  client.stockTransaction ??= {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  (env.orders as any).tableService = {
    findByIdOrFail: jest.fn(async (businessId: string, id: string) => {
      const t = env.db.tables.find(
        (r: Row) => r.id === id && r.businessId === businessId,
      );
      if (!t) throw new NotFoundException('Table not found');
      return t;
    }),
    startSession: jest.fn(async (_b: string, id: string) => {
      const t = env.db.tables.find((r: Row) => r.id === id);
      if (t) t.status = 'occupied';
    }),
    endSession: jest.fn(async (_b: string, id: string) => {
      const t = env.db.tables.find((r: Row) => r.id === id);
      if (t) t.status = 'available';
    }),
    seatReservationForTable: jest.fn().mockResolvedValue(undefined),
  };
  return { env, tillB, kds };
}

/** The hub's drain: whoever is signed in on the hub PC uploads, `via` = the hub. */
const viaHub = {
  userId: 'u-mgr',
  deviceSession: HUB,
  via: HUB,
  device: {
    id: HUB,
    businessId: BIZ,
    userId: null,
    kind: 'shared',
    mode: 'counter',
  },
};
const asTill = (device: string, userId = 'u-staff') => ({
  userId,
  deviceSession: device,
  device: {
    id: device,
    businessId: BIZ,
    userId: null,
    kind: 'shared',
    mode: 'counter',
  },
});

function createOn(
  mint: (k: OfflineCommandKind, p: Record<string, unknown>) => OfflineCommand,
  extra: Record<string, unknown> = {},
  items = [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
) {
  const orderId = testUuid();
  const lineIds = items.map(() => testUuid());
  const command = mint('order.create', {
    orderType: 'takeaway',
    items,
    ...extra,
    offline: {
      orderId,
      lineIds,
      capturedUnitPrices: items.map((i) => i.basePrice),
      ...(extra.offline as object),
    },
  });
  return { orderId, lineIds, command };
}

const order = (env: SyncEnv, id: string) =>
  env.db.orders.find((o: Row) => o.id === id)!;

describe('LAN-02 — replaying what the hub took while it was authority', () => {
  it('drains two tills and a KDS in arrival order: cross-till rounds, the same void twice, bumps, H labels', async () => {
    const { env, tillB, kds } = outlet();
    const a = createOn(
      (k, p) => env.cmd(k, p),
      { offline: { callLabel: 'H1', localRef: 'A-0001' } },
      [
        { ...line('m-tea', 'Tea', 2), basePrice: 20 },
        { ...line('m-dosa', 'Dosa', 1), basePrice: 80 },
      ],
    );
    // Till B adds a round to till A's order: it saw it on the hub replica.
    const roundLine = testUuid();
    const round = tillB.cmd(
      'order.addItems',
      {
        orderId: a.orderId,
        items: [{ ...line('m-tea', 'Tea', 1), basePrice: 20 }],
        offline: { lineIds: [roundLine], capturedUnitPrices: [20] },
      },
      { dependsOn: [a.command.id] },
    );
    // Both tills void the same line (the hub's replica had already made the
    // second one a no-op; the server agrees).
    const voidA = env.cmd(
      'order.voidItem',
      {
        orderId: a.orderId,
        itemId: a.lineIds[1],
        reason: 'customer_changed_mind',
      },
      { dependsOn: [a.command.id] },
    );
    const voidB = tillB.cmd(
      'order.voidItem',
      {
        orderId: a.orderId,
        itemId: a.lineIds[1],
        reason: 'customer_changed_mind',
      },
      { dependsOn: [a.command.id] },
    );
    const bump = kds.cmd(
      'kds.itemStatus',
      { orderId: a.orderId, itemIds: [a.lineIds[0]], status: 'ready' },
      { dependsOn: [a.command.id] },
    );
    const arrival = [a.command, round, voidA, voidB, bump];
    const res = await env.send(arrival, viaHub);
    expect(res.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
      'applied',
      'replayed',
      'applied',
    ]);
    const o = order(env, a.orderId);
    expect(o.callLabel).toBe('H1');
    expect(o.items.map((i: Row) => [i.id, i.status])).toEqual([
      [a.lineIds[0], 'ready'],
      [a.lineIds[1], 'cancelled'],
      [roundLine, expect.any(String)],
    ]);
    // Every row attributed to its own device, relayed by the hub.
    for (const c of arrival) {
      const rows = env.side.syncCommands.filter((r) => r.commandId === c.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ deviceId: c.deviceId, viaDeviceId: HUB });
    }

    // Reducer parity: the hub's replica estimate equals the server's bill.
    const ctx = reducerContextFrom(
      {
        revision: env.menu.revision,
        items: env.menu.items,
        categories: env.menu.categories,
      },
      { tax: { mode: 'flat' }, flatRate: 5, regimeDefaultRate: 5 },
    );
    const replica: Record<string, unknown> = {};
    for (const c of arrival) {
      const involved: Record<string, unknown> = {};
      for (const id of hubInvolvedOrders(c)) {
        if (replica[id]) involved[id] = replica[id];
      }
      Object.assign(replica, hubApply(involved, c, ctx).orders);
    }
    const hubCopy = localOrderFromHub(replica[a.orderId])!;
    expect(hubCopy.pricing.subtotal).toBe(o.pricing.subtotal);
    expect(hubCopy.pricing.total).toBe(o.pricing.total);
    expect(hubCopy.items.map((i) => [i.id, i.status])).toEqual(
      o.items.map((i: Row) => [i.id, i.status]),
    );
  });

  it('a transfer under the hub moves the order; its replay is a no-op', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command], viaHub);
    expect(order(env, a.orderId).tableId).toBe('t-1');
    const move = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      targetTableNumber: 'T2',
      offline: { hub: HUB },
    });
    const res = await env.send([move], viaHub);
    expect(res.results[0]).toMatchObject({ outcome: 'applied' });
    expect(order(env, a.orderId)).toMatchObject({
      tableId: 't-2',
      tableNumber: 'T2',
    });
    // The same command again (the till re-sends after the handback).
    const again = await env.send([move], asTill(TILL_B));
    expect(again.results[0].outcome).toBe('replayed');
    expect(
      env.side.syncCommands.filter((r) => r.commandId === move.id),
    ).toHaveLength(1);
  });

  it('a transfer captured offline without the hub, or naming a device that never was the hub, is refused', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command]);
    const noHub = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
    });
    const notAHub = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: KDS },
    });
    const res = await env.send([noHub, notAHub], asTill(TILL_B));
    expect(res.results.map((r) => [r.outcome, r.code])).toEqual([
      ['rejected', 'OFFLINE_ACTION_NOT_ALLOWED'],
      ['rejected', 'OFFLINE_ACTION_NOT_ALLOWED'],
    ]);
    expect(order(env, a.orderId).tableId).toBe('t-1');
  });

  it('a hub moved to another PC since still counts if it was the hub at the capture', async () => {
    const { env, tillB } = outlet();
    const old = 'hub-old-0001';
    env.side.devices.push({
      id: old,
      businessId: BIZ,
      kind: 'shared',
      platform: 'windows',
      isHub: false,
      revokedAt: null,
      publicKey: edKey().spki,
      keyAlgorithm: 'ed25519',
    });
    // The old PC became the hub an hour ago; the current one after the capture.
    env.db.auditLogs.find((l) => l.resourceId === HUB)!.createdAt = new Date(
      Date.now() + 3_600_000,
    );
    env.db.auditLogs.push({
      businessId: BIZ,
      action: 'device.hub_designated',
      resource: 'device',
      resourceId: old,
      createdAt: new Date(Date.now() - 3_600_000),
    });
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command]);
    const move = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-3',
      offline: { hub: old },
    });
    const res = await env.send([move], asTill(TILL_B));
    expect(res.results[0].outcome).toBe('applied');
  });

  it('a hub already replaced, or cleared, at the capture does not count', async () => {
    const { env, tillB } = outlet();
    const old = 'hub-old-0002';
    env.side.devices.push({
      id: old,
      businessId: BIZ,
      kind: 'shared',
      platform: 'windows',
      isHub: false,
      revokedAt: null,
      publicKey: edKey().spki,
      keyAlgorithm: 'ed25519',
    });
    // Old was the hub two days ago; the current hub since yesterday.
    env.db.auditLogs.push({
      businessId: BIZ,
      action: 'device.hub_designated',
      resource: 'device',
      resourceId: old,
      createdAt: new Date(Date.now() - 2 * 86_400_000),
    });
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command]);
    const citesOld = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: old },
    });
    const res = await env.send([citesOld], asTill(TILL_B));
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    // The current hub cleared an hour ago: a capture citing it now is refused.
    env.db.auditLogs.push({
      businessId: BIZ,
      action: 'device.hub_cleared',
      resource: 'device',
      resourceId: HUB,
      createdAt: new Date(Date.now() - 3_600_000),
    });
    const citesCleared = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: HUB },
    });
    const res2 = await env.send([citesCleared], asTill(TILL_B));
    expect(res2.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    expect(order(env, a.orderId).tableId).toBe('t-1');
  });

  it('a transfer already in effect (another command moved it) is a no-op: replayed, no session churn', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command], viaHub);
    const first = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: HUB },
    });
    await env.send([first], viaHub);
    const sessions = (env.orders as any).tableService;
    sessions.startSession.mockClear();
    sessions.endSession.mockClear();
    // Till A moved it to the same table too (its own command id).
    const second = env.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: HUB },
    });
    const res = await env.send([second], viaHub);
    expect(res.results[0].outcome).toBe('replayed');
    expect(sessions.startSession).not.toHaveBeenCalled();
    expect(sessions.endSession).not.toHaveBeenCalled();
    expect(
      env.side.syncCommands.filter((r) => r.commandId === second.id),
    ).toHaveLength(1);
  });

  it('a merge already in effect (another command merged it) is a no-op: replayed, nothing repriced', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p));
    const b = createOn((k, p) => tillB.cmd(k, p));
    await env.send([a.command, b.command], viaHub);
    const first = env.cmd(
      'order.merge',
      { orderId: a.orderId, sourceOrderId: b.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    await env.send([first], viaHub);
    const before = JSON.stringify(order(env, a.orderId).pricing);
    const second = tillB.cmd(
      'order.merge',
      { orderId: a.orderId, sourceOrderId: b.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    const res = await env.send([second], viaHub);
    expect(res.results[0].outcome).toBe('replayed');
    expect(JSON.stringify(order(env, a.orderId).pricing)).toBe(before);
    expect(order(env, a.orderId).items).toHaveLength(2);
  });

  it('a payment waits for the merge into its order, and is still recorded if that merge is refused', async () => {
    const { env, tillB } = outlet();
    const t = createOn((k, p) => env.cmd(k, p));
    const s = createOn((k, p) => tillB.cmd(k, p));
    await env.send([t.command, s.command], viaHub);
    const merge = env.cmd(
      'order.merge',
      { orderId: t.orderId, sourceOrderId: s.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    // Till B took cash on the merged order; its command cites the merge.
    const pay = tillB.cmd(
      'payment.record',
      {
        orderId: t.orderId,
        amount: 160,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { dependsOn: [t.command.id, merge.id] },
    );
    // Till B reaches the cloud first (the hub was lost): the payment waits.
    const early = await env.send([pay], asTill(TILL_B));
    expect(early.results[0]).toMatchObject({
      outcome: 'deferred',
      code: 'DEPENDENCY_PENDING',
    });
    expect(
      env.db.payments.filter((p: Row) => p.orderId === t.orderId),
    ).toHaveLength(0);
    // The merge lands, then the payment: the whole bill, nothing stranded.
    await env.send([merge], asTill(DEVICE, 'u-mgr'));
    const late = await env.send([pay], asTill(TILL_B));
    expect(late.results[0].outcome).toMatch(/^applied/);
    expect(order(env, s.orderId).status).toBe('cancelled');
    expect(
      env.db.payments.filter((p: Row) => p.orderId === t.orderId),
    ).toHaveLength(1);

    // A merge that is refused (its source was paid meanwhile) doesn't take
    // the cash with it: the payment lands on its own order.
    const t2 = createOn((k, p) => env.cmd(k, p));
    const s2 = createOn((k, p) => tillB.cmd(k, p));
    const paidS2 = tillB.cmd(
      'payment.record',
      {
        orderId: s2.orderId,
        amount: 10,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { dependsOn: [s2.command.id] },
    );
    await env.send([t2.command, s2.command, paidS2], viaHub);
    const refusedMerge = env.cmd(
      'order.merge',
      { orderId: t2.orderId, sourceOrderId: s2.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    expect((await env.send([refusedMerge], viaHub)).results[0].outcome).toBe(
      'rejected',
    );
    const pay2 = tillB.cmd(
      'payment.record',
      {
        orderId: t2.orderId,
        amount: 80,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { dependsOn: [t2.command.id, refusedMerge.id] },
    );
    const res2 = await env.send([pay2], viaHub);
    expect(res2.results[0].outcome).toMatch(/^applied/);
    expect(
      env.db.payments.filter((p: Row) => p.orderId === t2.orderId),
    ).toHaveLength(1);
  });

  it('a transfer to a table taken since is refused at replay (the server validates)', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p), {
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
    });
    await env.send([a.command], viaHub);
    env.db.tables.find((t: Row) => t.id === 't-2')!.status = 'out_of_service';
    const move = tillB.cmd('order.transfer', {
      orderId: a.orderId,
      targetTableId: 't-2',
      offline: { hub: HUB },
    });
    const res = await env.send([move], viaHub);
    expect(res.results[0]).toMatchObject({ outcome: 'rejected' });
    expect(order(env, a.orderId).tableId).toBe('t-1');
  });

  it('a merge under the hub by a manager folds the source; staff are refused; a paid source is refused', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p));
    const b = createOn((k, p) => tillB.cmd(k, p));
    await env.send([a.command, b.command], viaHub);

    const byStaff = tillB.cmd('order.merge', {
      orderId: a.orderId,
      sourceOrderId: b.orderId,
      offline: { hub: HUB },
    });
    const staffRes = await env.send([byStaff], viaHub);
    expect(staffRes.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });

    const byManager = tillB.cmd(
      'order.merge',
      { orderId: a.orderId, sourceOrderId: b.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    const res = await env.send([byManager], viaHub);
    expect(res.results[0].outcome).toBe('applied');
    expect(order(env, b.orderId)).toMatchObject({
      status: 'cancelled',
      mergedIntoOrderId: a.orderId,
    });
    expect(order(env, a.orderId).items).toHaveLength(2);
    // Replay: same end state.
    const again = await env.send([byManager], asTill(TILL_B));
    expect(again.results[0].outcome).toBe('replayed');

    // A paid source: the merge would strand its money.
    const c = createOn((k, p) => env.cmd(k, p));
    const d = createOn((k, p) => tillB.cmd(k, p));
    const pay = tillB.cmd(
      'payment.record',
      {
        orderId: d.orderId,
        amount: 10,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { dependsOn: [d.command.id] },
    );
    await env.send([c.command, d.command, pay], viaHub);
    const paidMerge = tillB.cmd(
      'order.merge',
      { orderId: c.orderId, sourceOrderId: d.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr' },
    );
    const paidRes = await env.send([paidMerge], viaHub);
    expect(paidRes.results[0].outcome).toBe('rejected');
    expect(order(env, d.orderId).status).not.toBe('cancelled');
  });

  it('a round captured on a merged source is redirected to the target', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => env.cmd(k, p));
    const b = createOn((k, p) => tillB.cmd(k, p));
    const merge = env.cmd(
      'order.merge',
      { orderId: a.orderId, sourceOrderId: b.orderId, offline: { hub: HUB } },
      { actor: 'u-mgr', dependsOn: [a.command.id] },
    );
    await env.send([a.command, b.command, merge], viaHub);
    const lateRound = tillB.cmd(
      'order.addItems',
      {
        orderId: b.orderId,
        items: [{ ...line('m-tea', 'Tea', 1), basePrice: 20 }],
        offline: { lineIds: [testUuid()], capturedUnitPrices: [20] },
      },
      { dependsOn: [b.command.id] },
    );
    const res = await env.send([lateRound], viaHub);
    expect(res.results[0].flags).toContain('redirected_to_merged_order');
    expect(order(env, a.orderId).items).toHaveLength(3);
  });
});

describe('LAN-02 — dedupe by command id across the hub, direct and autonomy paths', () => {
  it('drained by the hub, then sent directly by the till after the handback: replayed, one order', async () => {
    const { env } = outlet();
    const a = createOn((k, p) => env.cmd(k, p));
    const first = await env.send([a.command], viaHub);
    expect(first.results[0].outcome).toBe('applied');
    const direct = await env.send([a.command], asTill(DEVICE));
    expect(direct.results[0]).toMatchObject({
      outcome: 'replayed',
      refs: { orderId: a.orderId },
    });
    expect(env.db.orders.filter((o: Row) => o.id === a.orderId)).toHaveLength(
      1,
    );
  });

  it('the hub died holding commands; the till ran on its own and sent everything itself; the hub came back and drained: all replayed', async () => {
    const { env } = outlet();
    // Held by the hub (seq 1-2), then the hub dies; autonomy (seq 3).
    const a = createOn((k, p) => env.cmd(k, p));
    const round = env.cmd(
      'order.addItems',
      {
        orderId: a.orderId,
        items: [{ ...line('m-tea', 'Tea', 1), basePrice: 20 }],
        offline: { lineIds: [testUuid()], capturedUnitPrices: [20] },
      },
      { dependsOn: [a.command.id] },
    );
    const own = createOn((k, p) => env.cmd(k, p));
    // The cloud is back, the hub is still dead: the till drains 1-3 directly.
    const direct = await env.send(
      [a.command, round, own.command],
      asTill(DEVICE),
    );
    expect(direct.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
      'applied',
    ]);
    // The hub returns and drains what it held.
    const late = await env.send([a.command, round], viaHub);
    expect(late.results.map((r) => r.outcome)).toEqual([
      'replayed',
      'replayed',
    ]);
    expect(env.side.syncCommands).toHaveLength(3);
    expect(order(env, a.orderId).items).toHaveLength(2);
    // The till's chain is whole: nothing flagged chain_broken.
    expect(
      env.side.deviceSyncState.find((s) => s.deviceId === DEVICE)
        ?.chainBrokenAt ?? null,
    ).toBeNull();
    expect(order(env, a.orderId).offlineFlags ?? []).not.toContain(
      'chain_broken',
    );
  });

  it('the hub drains while the till sends the same commands directly (racing): each applies once', async () => {
    const { env, tillB } = outlet();
    const a = createOn((k, p) => tillB.cmd(k, p));
    const pay = tillB.cmd(
      'payment.record',
      {
        orderId: a.orderId,
        amount: 80,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { dependsOn: [a.command.id] },
    );
    const [viaRes, directRes] = await Promise.all([
      env.send([a.command, pay], viaHub),
      env.send([a.command, pay], asTill(TILL_B)),
    ]);
    const outcomes = [...viaRes.results, ...directRes.results].map(
      (r) => r.outcome,
    );
    // Each command finished on one path; the other path got its stored
    // answer (or waited on the dependency and gets it on the next send).
    for (const id of [a.command.id, pay.id]) {
      expect(
        env.side.syncCommands.filter((r) => r.commandId === id),
      ).toHaveLength(1);
    }
    expect(outcomes).not.toContain('rejected');
    const payments = env.db.payments.filter(
      (p: Row) => p.orderId === a.orderId,
    );
    expect(payments).toHaveLength(1);
  });
});
