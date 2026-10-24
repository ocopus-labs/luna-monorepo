// OFF-04b: offline sales from an owner's or manager's own (personal) device,
// on the in-memory money db (test/helpers/fake-sync-env.ts), as
// sync-tenders.spec.ts. The uploader rule changes (a personal device uploads
// only for its owner's session); everything after that is the same replay:
// signature, chain, the grant it cites (issued to this device for this
// business), the actor in that grant, caps and tenders.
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

import { ForbiddenException, Logger } from '@nestjs/common';
import { OFFLINE_ONLINE_GRANT } from '@ocopus/domain';
import {
  BIZ,
  DEVICE,
  OTHER_BIZ,
  createSyncEnv,
  line,
  testUuid,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const OWNER = 'u-mgr';

/** The env's device as Meera's own phone, with a grant listing only her. */
function personalEnv(): SyncEnv {
  const env = createSyncEnv();
  const row = env.side.devices[0];
  row.kind = 'personal';
  row.businessId = null;
  row.userId = OWNER;
  row.mode = null;
  env.grant.claims.staff = env.grant.claims.staff.filter(
    (s) => s.uid === OWNER,
  );
  env.grant.claims.deviceCode = null;
  env.side.offlineGrants[0].issuedTo = OWNER;
  return env;
}

const asOwner = {
  userId: OWNER,
  device: {
    id: DEVICE,
    businessId: null,
    userId: OWNER,
    kind: 'personal',
    mode: null,
  },
};

function create(env: SyncEnv, actor = OWNER) {
  const orderId = testUuid();
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
      offline: { orderId, lineIds: [testUuid()], capturedUnitPrices: [80] },
    },
    { actor },
  );
  return { orderId, command };
}

const pay = (
  env: SyncEnv,
  orderId: string,
  amount: number,
  method: 'cash' | 'card' | 'upi',
  extra: Record<string, unknown> = {},
) =>
  env.cmd(
    'payment.record',
    { orderId, amount, method, ...extra, offline: { paymentId: testUuid() } },
    { actor: OWNER },
  );

describe('OFF-04b — sync from an owner’s or manager’s own device', () => {
  it('an order and its cash payment taken offline on the manager’s phone apply once, attributed to them', async () => {
    const env = personalEnv();
    const { orderId, command } = create(env);
    const paid = pay(env, orderId, 84, 'cash', { cashReceived: 100 });
    const res = await env.send([command, paid, command], asOwner);
    expect(res.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
      'replayed',
    ]);
    const row = env.db.orders.find((o) => o.id === orderId)!;
    expect(row.offlineDeviceId).toBe(DEVICE);
    expect(row.paymentStatus).toBe('paid');
    expect(env.db.payments).toHaveLength(1);
    expect(env.db.orders.filter((o) => o.id === orderId)).toHaveLength(1);
  });

  it('only the device’s owner may upload from it: another user’s session is refused before the batch is read', async () => {
    const env = personalEnv();
    const { command } = create(env);
    await expect(
      env.send([command], { ...asOwner, userId: 'u-staff' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      env.send([command], { ...asOwner, deviceSession: 'another-device' }),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE' },
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a revoked personal device uploads nothing', async () => {
    const env = personalEnv();
    env.side.devices[0].revokedAt = new Date();
    const { command } = create(env);
    await expect(env.send([command], asOwner)).rejects.toMatchObject({
      response: { code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE' },
    });
  });

  it('someone not in the personal grant (a STAFF member using the phone) is rejected at replay', async () => {
    const env = personalEnv();
    const { command } = create(env, 'u-staff');
    const res = await env.send([command], asOwner);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTOR_NOT_MEMBER',
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a grant issued to another device (a shared till) can’t be cited from the phone', async () => {
    const env = personalEnv();
    const tillGrant = {
      ...env.side.offlineGrants[0],
      id: 'g-till',
      deviceId: 'till-1',
      claims: { ...env.grant.claims, jti: 'g-till', sub: 'till-1' },
    };
    env.side.offlineGrants.push(tillGrant);
    const orderId = testUuid();
    const command = env.cmd(
      'order.create',
      {
        orderType: 'takeaway',
        items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
        offline: { orderId, lineIds: [testUuid()], capturedUnitPrices: [80] },
      },
      { actor: OWNER, grantId: 'g-till' },
    );
    const res = await env.send([command], asOwner);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_GRANT_UNKNOWN',
    });
  });

  it('caps are enforced at replay: a tender the grant doesn’t list is refused; a discount over the cap is flagged and counted', async () => {
    const env = personalEnv();
    const me = env.grant.claims.staff[0];
    me.caps.tenders = ['cash'];
    me.caps.discountPct = 20;
    me.caps.discountMaxAmount = 0;
    me.caps.approveOffline = false;
    const { orderId, command } = create(env);
    await env.send([command], asOwner);

    const upi = await env.send([pay(env, orderId, 84, 'upi')], asOwner);
    expect(upi.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_TENDER_UNAVAILABLE',
    });
    expect(env.db.payments).toHaveLength(0);

    const big = env.cmd(
      'order.discount',
      { orderId, type: 'percentage', value: 40 },
      { actor: OWNER },
    );
    const res = await env.send([big], asOwner);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: expect.arrayContaining(['discount_over_offline_cap']),
    });
  });

  it('a command captured after the personal grant expired is rejected', async () => {
    const env = personalEnv();
    const late = new Date((env.grant.claims.exp + 3600) * 1000);
    const orderId = testUuid();
    const command = env.cmd(
      'order.create',
      {
        orderType: 'takeaway',
        items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
        offline: { orderId, lineIds: [testUuid()], capturedUnitPrices: [80] },
      },
      { actor: OWNER, capturedAt: late },
    );
    const res = await env.send([command], asOwner);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_GRANT_EXPIRED',
    });
  });

  it('a STAFF member’s own device (never granted) can’t upload at all, not even online-captured commands', async () => {
    const env = personalEnv();
    env.side.devices[0].userId = 'u-staff';
    const orderId = testUuid();
    const command = env.cmd(
      'order.create',
      {
        orderType: 'takeaway',
        items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
        offline: { orderId, lineIds: [testUuid()], capturedUnitPrices: [80] },
      },
      { actor: 'u-staff', grantId: OFFLINE_ONLINE_GRANT },
    );
    const asStaff = {
      userId: 'u-staff',
      device: { ...asOwner.device, userId: 'u-staff' },
    };
    await expect(env.send([command], asStaff)).rejects.toMatchObject({
      response: { code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE' },
    });
    // Even with a grant row on record (a manager since demoted to STAFF),
    // online-captured commands from a personal device need MANAGER+.
    env.side.offlineGrants[0].issuedTo = 'u-staff';
    const res = await env.send([command], asStaff);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a manager since demoted to STAFF still drains what they took offline under their grant', async () => {
    const env = personalEnv();
    const { orderId, command } = create(env);
    // Demoted after capture: the member row now says staff.
    const member = env.side.businessUsers.find((m) => m.userId === OWNER)!;
    member.role = 'staff';
    const res = await env.send([command], { ...asOwner, role: 'staff' });
    expect(res.results[0].outcome).toBe('applied');
    expect(env.db.orders.find((o) => o.id === orderId)).toBeDefined();
  });

  it('one personal device selling for two businesses keeps one chain: no false chain_broken', async () => {
    const env = personalEnv();
    const first = create(env);
    const second = create(env);
    const a = await env.send([first.command, second.command], asOwner);
    expect(a.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    // The device then sold seq 3 for another business (its rows and the
    // device-wide state as the server recorded them there).
    const h3 = 'f'.repeat(64);
    env.side.syncCommands.push({
      businessId: OTHER_BIZ,
      commandId: testUuid(),
      deviceId: DEVICE,
      seq: 3,
      hash: h3,
      prevHash: env.seqState.prevHash,
      grantId: 'g-other',
    });
    const state = env.side.deviceSyncState.find((s) => s.deviceId === DEVICE)!;
    expect(state.lastSeq).toBe(2);
    Object.assign(state, { lastSeq: 3, lastHash: h3, businessId: OTHER_BIZ });
    env.seqState.seq = 3;
    env.seqState.prevHash = h3;
    // Back on this business at seq 4: the chain continues device-wide.
    const third = create(env);
    const b = await env.send([third.command], asOwner);
    expect(b.results[0].outcome).toBe('applied');
    expect(b.results[0].flags ?? []).not.toContain('chain_broken');
    expect(state.chainBrokenAt ?? null).toBeNull();
    const row = env.side.deviceSyncState.find((s) => s.deviceId === DEVICE)!;
    expect(row).toMatchObject({ lastSeq: 4, businessId: BIZ });
  });

  it('the business comes from the URL: commands signed for this business only', async () => {
    const env = personalEnv();
    const { command } = create(env);
    expect(command.businessId).toBe(BIZ);
    const res = await env.send([command], asOwner);
    expect(res.results[0].outcome).toBe('applied');
  });
});
