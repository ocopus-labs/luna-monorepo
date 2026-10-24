// LAN-01 (offline-write-brief §10.4, BE-LAN-01): commands relayed by the
// outlet hub. The hub forwards a till's signed commands with a batch-level
// `via: hubDeviceId`; each command keeps its own capture signature, checked
// with its capturing device's key, and the server dedupes by command id, so
// a command sent both directly and through the hub applies once. On the
// in-memory money db (test/helpers/fake-sync-env.ts), as the other sync specs.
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

import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { Logger } from '@nestjs/common';
import {
  OFFLINE_ONLINE_GRANT,
  offlineCommandSigningInput,
  verifySyncReceipt,
  type OfflineCommand,
} from '@ocopus/domain';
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

const HUB = 'hub-1';

/** The offline grant key: it also signs relayed batches' receipts. */
const GRANT_KEY = generateKeyPairSync('ed25519');
const GRANT_JWK = {
  kid: 'k-test',
  kty: 'OKP' as const,
  crv: 'Ed25519' as const,
  alg: 'EdDSA' as const,
  x: (GRANT_KEY.publicKey.export({ format: 'jwk' }) as { x: string }).x,
};
const KEYRING = {
  signing: {
    kid: 'k-test',
    privateKey: GRANT_KEY.privateKey,
    publicKey: GRANT_JWK,
  },
  published: [GRANT_JWK],
  ephemeral: false,
  problems: [],
};

function hubKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    spki: (publicKey as KeyObject)
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
    privateKey,
  };
}

/** The env's till plus a designated hub PC of the same business. */
function hubEnv(over: Record<string, unknown> = {}): {
  env: SyncEnv;
  hub: ReturnType<typeof hubKey>;
} {
  const env = createSyncEnv({ keyring: KEYRING });
  const hub = hubKey();
  env.side.devices.push({
    id: HUB,
    businessId: BIZ,
    kind: 'shared',
    mode: 'kitchen',
    publicKey: hub.spki,
    keyAlgorithm: 'ed25519',
    isHub: true,
    revokedAt: null,
    ...over,
  });
  return { env, hub };
}

/** Whoever is signed in on the hub PC uploads; the hub device signed the request. */
const viaHub = {
  userId: 'u-mgr',
  deviceSession: HUB,
  via: HUB,
  device: {
    id: HUB,
    businessId: BIZ,
    userId: null,
    kind: 'shared',
    mode: 'kitchen',
  },
};

function create(env: SyncEnv, opts: Parameters<SyncEnv['cmd']>[2] = {}) {
  const orderId = testUuid();
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
      offline: { orderId, lineIds: [testUuid()], capturedUnitPrices: [80] },
    },
    opts,
  );
  return { orderId, command };
}

describe('LAN-01 — commands relayed by the outlet hub', () => {
  it('applies a till’s command relayed by the hub, attributed to the till, with `via` recorded', async () => {
    const { env } = hubEnv();
    const { orderId, command } = create(env);
    const res = await env.send([command], viaHub);
    expect(res.results[0].outcome).toBe('applied');
    const order = env.db.orders.find((o) => o.id === orderId)!;
    // The sale belongs to the till that captured it, not to the hub.
    expect(order.offlineDeviceId).toBe(DEVICE);
    const row = env.side.syncCommands.find((r) => r.commandId === command.id)!;
    expect(row).toMatchObject({
      deviceId: DEVICE,
      viaDeviceId: HUB,
      businessId: BIZ,
    });
    const audit = env.db.auditLogs.find(
      (a) =>
        a.action === 'sync.command_applied' &&
        a.details?.commandId === command.id,
    )!;
    expect(audit.details).toMatchObject({ deviceId: DEVICE, via: HUB });
    // The till's chain advanced (not the hub's).
    expect(
      env.side.deviceSyncState.find((s) => s.deviceId === DEVICE)?.lastSeq,
    ).toBe(1);
    expect(
      env.side.deviceSyncState.find((s) => s.deviceId === HUB),
    ).toBeUndefined();
  });

  it('a command sent through the hub and then directly applies once (dedupe by command id)', async () => {
    const { env } = hubEnv();
    const { orderId, command } = create(env);
    const viaRes = await env.send([command], viaHub);
    const direct = await env.send([command]);
    expect(viaRes.results[0].outcome).toBe('applied');
    expect(direct.results[0]).toMatchObject({
      outcome: 'replayed',
      refs: { orderId },
    });
    expect(env.db.orders.filter((o) => o.id === orderId)).toHaveLength(1);
    expect(
      env.side.syncCommands.filter((r) => r.commandId === command.id),
    ).toHaveLength(1);
  });

  it('a command sent directly and then relayed by the hub applies once', async () => {
    const { env } = hubEnv();
    const { orderId, command } = create(env);
    const paid = env.cmd('payment.record', {
      orderId,
      amount: 84,
      method: 'cash',
      cashReceived: 100,
      offline: { paymentId: testUuid() },
    });
    const direct = await env.send([command, paid]);
    const relayed = await env.send([command, paid], viaHub);
    expect(direct.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
    ]);
    expect(relayed.results.map((r) => r.outcome)).toEqual([
      'replayed',
      'replayed',
    ]);
    expect(env.db.orders.filter((o) => o.id === orderId)).toHaveLength(1);
    expect(env.db.payments).toHaveLength(1);
    // The stored row keeps the first copy's origin (sent directly).
    expect(
      env.side.syncCommands.find((r) => r.commandId === command.id)
        ?.viaDeviceId,
    ).toBeUndefined();
  });

  it('the same command racing directly and through the hub still applies once', async () => {
    const { env } = hubEnv();
    const { orderId, command } = create(env);
    const [a, b] = await Promise.all([
      env.send([command]),
      env.send([command], viaHub),
    ]);
    const outcomes = [a.results[0].outcome, b.results[0].outcome].sort();
    expect(outcomes).toEqual(['applied', 'replayed']);
    expect(env.db.orders.filter((o) => o.id === orderId)).toHaveLength(1);
  });

  it('refuses `via` from a device that isn’t the designated hub, before reading the batch', async () => {
    const { env } = hubEnv({ isHub: false });
    const { command } = create(env);
    await expect(env.send([command], viaHub)).rejects.toMatchObject({
      response: { code: 'HUB_NOT_DESIGNATED' },
    });
    expect(env.db.orders).toHaveLength(0);
    expect(env.side.syncCommands).toHaveLength(0);
  });

  it('refuses `via` naming another device than the uploader', async () => {
    const { env } = hubEnv();
    const { command } = create(env);
    // The till itself claims to be relaying for the hub.
    await expect(env.send([command], { via: HUB })).rejects.toMatchObject({
      response: { code: 'HUB_NOT_DESIGNATED' },
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a hub of another business can’t relay into this one', async () => {
    const { env } = hubEnv({ businessId: OTHER_BIZ });
    const { command } = create(env);
    await expect(
      env.send([command], {
        ...viaHub,
        device: { ...viaHub.device, businessId: OTHER_BIZ },
      }),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE' },
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a revoked hub uploads nothing', async () => {
    const { env } = hubEnv({ revokedAt: new Date() });
    const { command } = create(env);
    await expect(env.send([command], viaHub)).rejects.toMatchObject({
      response: { code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE' },
    });
  });

  it.each([
    ['revoked', { revokedAt: new Date() }],
    ['of another business', { businessId: OTHER_BIZ }],
    ['personal', { kind: 'personal', businessId: null, userId: 'u-mgr' }],
  ])(
    'rejects (and doesn’t store) a relayed command from a %s till',
    async (_label, over) => {
      const { env } = hubEnv();
      Object.assign(env.side.devices[0], over);
      const { orderId, command } = create(env);
      const res = await env.send([command], viaHub);
      expect(res.results[0]).toMatchObject({
        outcome: 'rejected',
        code: 'OFFLINE_SIGNATURE_INVALID',
      });
      expect(env.db.orders.find((o) => o.id === orderId)).toBeUndefined();
      expect(env.side.syncCommands).toHaveLength(0);
    },
  );

  it('rejects a relayed command naming an unknown device', async () => {
    const { env } = hubEnv();
    const { command } = create(env);
    const forged = env.resign({
      ...command,
      deviceId: 'ghost-device',
    } as OfflineCommand);
    const res = await env.send([forged], viaHub);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
  });

  it('the hub can’t forge a till’s command: its own key doesn’t verify as the till', async () => {
    const { env, hub } = hubEnv();
    const { command } = create(env);
    const { sig: _sig, ...unsigned } = command;
    const forged = {
      ...unsigned,
      payload: { ...unsigned.payload, orderType: 'takeaway', note: 'x' },
      sig: sign(
        null,
        Buffer.from(offlineCommandSigningInput(unsigned), 'utf8'),
        hub.privateKey,
      ).toString('base64url'),
    };
    const res = await env.send([forged], viaHub);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a tampered relayed command (bytes changed after capture) is rejected', async () => {
    const { env } = hubEnv();
    const { command } = create(env);
    const tampered = { ...command, menuRevision: command.menuRevision + 1 };
    const res = await env.send([tampered], viaHub);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
  });

  it('without `via`, the hub still can’t upload a till’s command as its own', async () => {
    const { env } = hubEnv();
    const { command } = create(env);
    const res = await env.send([command], { ...viaHub, via: undefined });
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
  });

  describe('commands captured online on the till', () => {
    it('apply through the hub when the actor is signed in on that till', async () => {
      const { env } = hubEnv();
      env.side.sessions.push({
        id: 's-till',
        deviceId: DEVICE,
        userId: 'u-staff',
        impersonatedBy: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      const { orderId, command } = create(env, {
        grantId: OFFLINE_ONLINE_GRANT,
      });
      const res = await env.send([command], viaHub);
      expect(res.results[0].outcome).toBe('applied');
      expect(env.db.orders.find((o) => o.id === orderId)).toBeDefined();
    });

    it('are refused when the actor isn’t signed in on the capturing till (the hub’s session doesn’t count)', async () => {
      const { env } = hubEnv();
      // Signed in on the hub, not on the till.
      env.side.sessions.push({
        id: 's-hub',
        deviceId: HUB,
        userId: 'u-staff',
        impersonatedBy: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      const { command } = create(env, { grantId: OFFLINE_ONLINE_GRANT });
      const res = await env.send([command], { ...viaHub, userId: 'u-staff' });
      expect(res.results[0]).toMatchObject({
        outcome: 'rejected',
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
      });
      expect(env.db.orders).toHaveLength(0);
    });

    it('are refused from a support (impersonation) session or an expired one', async () => {
      const { env } = hubEnv();
      env.side.sessions.push(
        {
          id: 's-support',
          deviceId: DEVICE,
          userId: 'u-staff',
          impersonatedBy: 'admin-1',
          expiresAt: new Date(Date.now() + 3_600_000),
        },
        {
          id: 's-old',
          deviceId: DEVICE,
          userId: 'u-staff',
          impersonatedBy: null,
          expiresAt: new Date(Date.now() - 1000),
        },
      );
      const { command } = create(env, { grantId: OFFLINE_ONLINE_GRANT });
      const res = await env.send([command], viaHub);
      expect(res.results[0]).toMatchObject({
        outcome: 'rejected',
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
      });
    });

    it('are refused for a member who is no longer active', async () => {
      const { env } = hubEnv();
      env.side.sessions.push({
        id: 's-till',
        deviceId: DEVICE,
        userId: 'u-staff',
        impersonatedBy: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      env.side.businessUsers.find((u) => u.userId === 'u-staff')!.status =
        'suspended';
      const { command } = create(env, { grantId: OFFLINE_ONLINE_GRANT });
      const res = await env.send([command], viaHub);
      expect(res.results[0]).toMatchObject({
        outcome: 'rejected',
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
      });
    });
  });

  it('rejects a malformed `via`', async () => {
    const { env } = hubEnv();
    const { command } = create(env);
    await expect(
      env.sync.syncCommands(
        BIZ,
        { commands: [command], via: 42 },
        { user: { id: 'u-mgr' }, session: { deviceId: HUB } } as never,
        viaHub.device as never,
        { role: 'manager' },
      ),
    ).rejects.toMatchObject({ response: { code: 'OFFLINE_BATCH_INVALID' } });
  });

  describe('the cloud’s receipt (the till trusts the hub’s answer only with it)', () => {
    const ed25519 = async (
      key: Uint8Array,
      sig: Uint8Array,
      data: Uint8Array,
    ) => {
      const { createPublicKey, verify } = await import('crypto');
      const pub = createPublicKey({
        key: {
          kty: 'OKP',
          crv: 'Ed25519',
          x: Buffer.from(key).toString('base64url'),
        },
        format: 'jwk',
      });
      return verify(null, Buffer.from(data), pub, Buffer.from(sig));
    };

    it('signs a relayed batch’s results for this business and hub', async () => {
      const { env } = hubEnv();
      const { command } = create(env);
      const res = await env.send([command], viaHub);
      expect(res.receipt?.kid).toBe('k-test');
      const wire = JSON.parse(JSON.stringify(res)) as unknown;
      const opts = {
        businessId: BIZ,
        via: HUB,
        commandIds: [command.id],
        verifier: ed25519,
      };
      expect(await verifySyncReceipt(wire, [GRANT_JWK], opts)).toBe(true);
      // Another hub, or an answer the hub edited, doesn't verify.
      expect(
        await verifySyncReceipt(wire, [GRANT_JWK], { ...opts, via: 'hub-2' }),
      ).toBe(false);
      const edited = JSON.parse(JSON.stringify(res)) as {
        results: Array<{ outcome: string }>;
      };
      edited.results[0].outcome = 'replayed';
      expect(await verifySyncReceipt(edited, [GRANT_JWK], opts)).toBe(false);
    });

    it('a batch sent directly carries no receipt', async () => {
      const { env } = hubEnv();
      const { command } = create(env);
      const res = await env.send([command]);
      expect(res.receipt).toBeUndefined();
    });
  });

  it('a relayed till command can’t cite a grant issued to the hub', async () => {
    const { env } = hubEnv();
    const hubGrant = {
      ...env.side.offlineGrants[0],
      id: 'g-hub',
      deviceId: HUB,
      claims: { ...env.grant.claims, jti: 'g-hub', sub: HUB },
    };
    env.side.offlineGrants.push(hubGrant);
    const { command } = create(env, { grantId: 'g-hub' });
    const res = await env.send([command], viaHub);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_GRANT_UNKNOWN',
    });
    expect(env.db.orders).toHaveLength(0);
  });

  // A cash payment racing directly and through the hub is proven on Postgres
  // (test/lan-hub.e2e-spec.ts): this in-memory db rolls a failed transaction
  // back by restoring a snapshot of everything, so it can't interleave two.
});
