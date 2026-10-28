import { HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RETENTION } from '@ocopus/domain';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';
import { AdminService } from './admin.service';

/**
 * CH-4a characterisation suite. Pins what `AdminService` does today, through
 * its public methods only, so the file split (CH-4) can be checked against
 * it: prisma arguments, return shapes, error codes, audit rows (tenant
 * `auditLog` and platform `platformAuditLog`) and query counts. Nothing here
 * says the behaviour is right; it says it didn't move.
 */

export type Ctx = { adminId: string; ipAddress?: string; userAgent?: string };
export type Where = { where: Record<string, unknown> };
export type Data = { data: Record<string, unknown> };
export type Row = Record<string, unknown>;

export const CTX: Ctx = {
  adminId: 'admin-1',
  ipAddress: '10.0.0.1',
  userAgent: 'jest',
};
export const BARE: Ctx = { adminId: 'admin-1' };
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const NOW = new Date('2026-10-28T06:00:00.000Z');
export const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
export const dec = (v: number | string) => new Prisma.Decimal(v);
export const resolved = (value?: unknown) => jest.fn().mockResolvedValue(value);
export const echoData = (extra: Row = {}) =>
  jest.fn(({ data }: Data) => Promise.resolve({ ...extra, ...data }));

// ── Harness ──────────────────────────────────────────────────────────────

export function makeTx() {
  return {
    $queryRaw: resolved([]),
    business: {
      findUnique: resolved(null),
      findUniqueOrThrow: resolved({
        id: 'b-1',
        status: 'deleted',
        settings: { paymentCredentials: { key: 'secret' }, tax: { gst: 5 } },
      }),
      update: echoData({
        id: 'b-1',
        settings: { paymentCredentials: { key: 'secret' }, tax: { gst: 5 } },
      }),
    },
    webhookEvent: {
      findUniqueOrThrow: resolved({ attempts: 3 }),
      findUnique: resolved({ status: 'failed' }),
      updateMany: resolved({ count: 0 }),
    },
    auditLog: { create: resolved({}) },
    platformAuditLog: { create: resolved({}) },
    user: { update: resolved({}) },
    session: { delete: resolved({}), deleteMany: resolved({ count: 0 }) },
    subscriptionPlan: { create: resolved({}), update: resolved({}) },
    platformSetting: { findMany: resolved([]), upsert: resolved({}) },
    twoFactor: { deleteMany: resolved({ count: 1 }) },
  };
}
export type Tx = ReturnType<typeof makeTx>;

export function makePrisma(tx: Tx) {
  return {
    $queryRaw: resolved([{ n: 0 }]),
    business: { findUnique: resolved(null), findMany: resolved([]) },
    businessUser: { findMany: resolved([]) },
    franchiseUser: { findMany: resolved([]) },
    order: { findMany: resolved([]) },
    payment: { groupBy: resolved([]) },
    user: {
      findUnique: resolved(null),
      findFirst: resolved(null),
      findMany: resolved([]),
    },
    session: { findMany: resolved([]), findFirst: resolved(null) },
    subscription: {
      findUnique: resolved(null),
      findFirst: resolved(null),
      findMany: resolved([]),
      count: resolved(0),
      groupBy: resolved([]),
    },
    subscriptionPlan: {
      findUnique: resolved(null),
      findFirst: resolved(null),
      findMany: resolved([]),
    },
    subscriptionMrrEvent: { findMany: resolved([]) },
    subscriptionPayment: { findMany: resolved([]) },
    webhookEvent: {
      findUnique: resolved(null),
      findMany: resolved([]),
      count: resolved(0),
    },
    billingDrift: { findMany: resolved([]) },
    platformAuditLog: { create: resolved({}), findMany: resolved([]) },
    auditLog: { findMany: resolved([]), count: resolved(0) },
    platformSetting: { findMany: resolved([]) },
    $transaction: jest.fn((fn: (t: Tx) => Promise<unknown>) => fn(tx)),
  };
}

export function makeService() {
  const tx = makeTx();
  const prisma = makePrisma(tx);
  const cache = {
    get: resolved(undefined),
    set: resolved(undefined),
    del: resolved(undefined),
  };
  const gateway = {
    describeProduct: resolved({
      recurring: true,
      interval: 'month',
      currency: 'INR',
      pricePaise: null,
    }),
  };
  const billingWebhooks = {
    reclaim: resolved(true),
    process: resolved('processed'),
  };
  const metrics = { activeBusinesses: resolved(7) };
  const svc = new AdminService(
    prisma as never,
    cache as never,
    {} as never,
    {} as never,
    billingWebhooks as never,
    {} as never,
    gateway as never,
    metrics as never,
  );
  return { svc, prisma, tx, cache, gateway, billingWebhooks, metrics };
}
export type H = ReturnType<typeof makeService>;

// ── Readers and shared expectations ──────────────────────────────────────

export const argOf = (m: jest.Mock, i = 0): Row =>
  (m.mock.calls as unknown[][])[i][0] as Row;
export const dataOf = (m: jest.Mock, i = 0) => argOf(m, i).data as Row;
export const order = (m: jest.Mock, i = 0) => m.mock.invocationCallOrder[i];

export async function caught(p: Promise<unknown>): Promise<HttpException> {
  try {
    await p;
  } catch (e) {
    return e as HttpException;
  }
  throw new Error('expected the call to throw');
}

export async function expectHttp(
  p: Promise<unknown>,
  cls: abstract new (...args: never[]) => HttpException,
  body: Row,
) {
  const err = await caught(p);
  expect(err).toBeInstanceOf(cls);
  expect(err.getResponse()).toMatchObject(body);
}

/** The full `platformAuditLog.create` data `writePlatformAudit` builds. */
export const platformRow = (entry: Row, ctx: Ctx = CTX) => ({
  data: {
    actorUserId: ctx.adminId,
    targetId: null,
    businessId: null,
    reason: null,
    before: undefined,
    after: undefined,
    impersonationSessionId: null,
    ip: ctx.ipAddress ?? null,
    userAgent: ctx.userAgent ?? null,
    ...entry,
  },
});

export const tenantRow = (entry: Row, ctx: Ctx = CTX) => ({
  data: {
    userId: ctx.adminId,
    resource: 'business',
    ipAddress: ctx.ipAddress ?? null,
    userAgent: ctx.userAgent ?? null,
    ...entry,
  },
});

export const CLEARED_CLOSING = {
  closingRequestedAt: null,
  closingRequestedBy: null,
  closingSource: null,
  closingPurgeAfter: null,
};

export function expectClosingColumns(data: Row, startedAt: number) {
  const requested = data.closingRequestedAt as Date;
  expect(data).toMatchObject({
    closingRequestedBy: 'admin-1',
    closingSource: 'admin',
  });
  expect(requested.getTime()).toBeGreaterThanOrEqual(startedAt);
  expect((data.closingPurgeAfter as Date).getTime() - requested.getTime()).toBe(
    RETENTION.businessClosingDays * DAY,
  );
}

export const businessFeaturesKey = accessCacheKeys.businessFeatures('b-1');
export const userBusinessesKey = accessCacheKeys.userBusinesses('u-1');

export function delOrder(h: H, key: string): number {
  const i = (h.cache.del.mock.calls as unknown[][]).findIndex(
    ([k]) => k === key,
  );
  return i < 0 ? -1 : order(h.cache.del, i);
}

/** Quiet Nest's logger for a suite (and restore every spy after each test). */
export function quietLogs() {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
}

// ── Shared fixtures ──────────────────────────────────────────────────────

export const PRO_REF = { id: 'plan-pro', slug: 'pro', displayName: 'Pro' };

export const BIZ_REF = {
  id: 'b-1',
  name: 'Cafe',
  slug: 'cafe',
  type: 'restaurant',
  status: 'active',
};

export const livePlan = (businessId: string, over: Row = {}) => ({
  businessId,
  status: 'active',
  source: 'razorpay',
  cancelAtPeriodEnd: false,
  plan: { slug: 'pro', displayName: 'Pro' },
  ...over,
});

export const subscriptionRow = (over: Row = {}) => ({
  id: 's-1',
  businessId: 'b-1',
  business: { id: 'b-1', name: 'Cafe', type: 'restaurant' },
  billingUserId: 'u-1',
  billingUser: { id: 'u-1', email: 'payer@example.test' },
  plan: PRO_REF,
  status: 'active',
  source: 'dodo', // dodo-only: a Dodo-billed fixture row
  dodoSubscriptionId: 'sub_dodo',
  razorpaySubscriptionId: null,
  recurringAmountPaise: 49900,
  billingInterval: 'month',
  currency: 'INR',
  currentPeriodEnd: new Date('2026-11-15T00:00:00.000Z'),
  trialEnd: null,
  compUntil: null,
  pastDueEndsAt: null,
  cancelAtPeriodEnd: false,
  createdAt: at(-30 * DAY),
  billingLegalName: 'Acme Pvt Ltd',
  taxId: '27ABCDE1234F1Z5',
  billingStateCode: '27',
  billingPincode: '411001',
  ...over,
});

export const DAY_1 = new Date('2026-10-01T10:00:00.000Z');
