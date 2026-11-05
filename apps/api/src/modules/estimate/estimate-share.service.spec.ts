/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built prisma mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/order', () => ({ OrderService: class {} }));

import { createHash } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { EstimateShareService, shareExpiry } from './estimate-share.service';

/**
 * RX-70 estimate sharing. Contracts:
 * - the link carries a 43-char bearer token; only its SHA-256 is stored,
 *   scoped by business, and sharing a draft marks it sent (a declined one
 *   can't be shared);
 * - the link lives until the end of validity + 30 days;
 * - `publicView` answers every miss (malformed token, unknown, expired,
 *   deleted/suspended business) with the same 404 ESTIMATE_LINK_NOT_FOUND,
 *   takes the business from the row (never the request) and shows the
 *   customer by name only.
 */

const B = 'biz-A';
const ACTOR = { userId: 'u-mgr', name: 'Meera', role: 'manager' };
const DAY = 86_400_000;
const TOKEN = 'A'.repeat(43);
const day = (key: string) => new Date(`${key}T00:00:00Z`);

function estimateRow(over: Record<string, unknown> = {}) {
  return {
    id: 'est-1',
    businessId: B,
    number: 'EST2627/000004',
    status: 'draft',
    customerId: 'cust-1',
    walkInName: null,
    issuedOn: day('2026-11-01'),
    validUntil: day('2026-11-16'),
    notes: null,
    currency: 'INR',
    total: '1180.00',
    pricing: {
      lines: [
        {
          lineIndex: 0,
          name: 'Kettle',
          quantity: 1,
          unitPrice: '1000.00',
          amount: '1000.00',
          discountAmount: '0.00',
          taxRate: 18,
          taxCode: null,
        },
      ],
      totals: { total: '1180.00' },
    },
    shareExpiresAt: new Date(Date.now() + 5 * DAY),
    ...over,
  };
}

const BUSINESS = {
  name: 'Kapda House',
  logo: null,
  address: { line1: 'MG Road', city: 'Pune' },
  settings: {},
  status: 'active',
  timezone: 'Asia/Kolkata',
  enabledFeatures: ['pos', 'estimates'],
};

interface Opts {
  row?: Record<string, unknown> | null;
  business?: Record<string, unknown> | null;
}

function setup(o: Opts = {}) {
  const row = o.row === null ? null : estimateRow(o.row);
  const business = o.business === null ? null : { ...BUSINESS, ...o.business };
  const prisma = {
    estimate: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    business: { findUnique: jest.fn().mockResolvedValue(business) },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ name: 'Asha', erasedAt: null }),
    },
  };
  const estimates = {
    owned: jest.fn().mockResolvedValue(row),
    assertMayWrite: jest.fn().mockResolvedValue(undefined),
    markSent: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue({ id: 'est-1' }),
  };
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const service = new EstimateShareService(
    prisma as any,
    estimates as any,
    { render: jest.fn() } as any,
    audit as any,
  );
  return { service, prisma, estimates, audit };
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function notFoundBody(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(NotFoundException);
  return (e as NotFoundException).getResponse();
}

describe('share', () => {
  it('stores only the SHA-256 of the token, scoped by business, and marks the draft sent', async () => {
    const { service, prisma, estimates } = setup();
    const res = await service.share(B, ACTOR, 'est-1');
    const token = decodeURIComponent(res.url.split('/').pop() ?? '');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const arg = prisma.estimate.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'est-1', businessId: B });
    expect(arg.data.shareTokenHash).toBe(sha(token));
    expect(JSON.stringify(arg)).not.toContain(token);
    expect(estimates.markSent).toHaveBeenCalledWith(B, 'est-1', ACTOR.userId);
    expect(res.text).toContain(res.url);
  });

  it('each share issues a fresh token', async () => {
    const { service, prisma } = setup();
    await service.share(B, ACTOR, 'est-1');
    await service.share(B, ACTOR, 'est-1');
    const [a, b] = prisma.estimate.updateMany.mock.calls.map(
      (c: any) => c[0].data.shareTokenHash,
    );
    expect(a).not.toBe(b);
  });

  it('the link lives through validity + 30 days', async () => {
    const { service, prisma } = setup();
    const res = await service.share(B, ACTOR, 'est-1');
    const expires =
      prisma.estimate.updateMany.mock.calls[0][0].data.shareExpiresAt;
    expect(expires).toEqual(day('2026-12-17'));
    expect(res.expiresAt).toBe('2026-12-17T00:00:00.000Z');
    expect(shareExpiry('2026-11-16')).toEqual(day('2026-12-17'));
  });

  it('a declined estimate is not shared', async () => {
    const { service, prisma, estimates } = setup({
      row: { status: 'declined' },
    });
    const e = await service
      .share(B, ACTOR, 'est-1')
      .catch((err: any) => err.getResponse());
    expect(e.code).toBe('ESTIMATE_STATUS_INVALID');
    expect(prisma.estimate.updateMany).not.toHaveBeenCalled();
    expect(estimates.markSent).not.toHaveBeenCalled();
  });
});

describe('publicView', () => {
  it('looks the row up by the token hash; the business from the row', async () => {
    const { service, prisma } = setup();
    const view = await service.publicView(TOKEN);
    expect(prisma.estimate.findUnique.mock.calls[0][0].where).toEqual({
      shareTokenHash: sha(TOKEN),
    });
    expect(prisma.business.findUnique.mock.calls[0][0].where).toEqual({
      id: B,
    });
    expect(prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: 'cust-1',
      businessId: B,
    });
    expect(view).toMatchObject({
      number: 'EST2627/000004',
      customerName: 'Asha',
      business: { name: 'Kapda House' },
    });
  });

  it('shows no contact details', async () => {
    const { service, prisma } = setup();
    const view = await service.publicView(TOKEN);
    expect(prisma.customer.findFirst.mock.calls[0][0].select).toEqual({
      name: true,
      erasedAt: true,
    });
    expect(JSON.stringify(view)).not.toMatch(/phone|email/i);
  });

  it('a declined estimate and a business with Estimates off answer the one 404', async () => {
    const declined = setup({ row: { status: 'declined' } });
    const a = await declined.service
      .publicView(TOKEN)
      .catch((e: any) => e.getResponse());
    expect(a.code).toBe('ESTIMATE_LINK_NOT_FOUND');
    const off = setup({ business: { ...BUSINESS, enabledFeatures: ['pos'] } });
    const b = await off.service
      .publicView(TOKEN)
      .catch((e: any) => e.getResponse());
    expect(b).toEqual(a);
  });

  it('an erased customer has no name on the page', async () => {
    const { service, prisma } = setup();
    prisma.customer.findFirst.mockResolvedValue({
      name: 'Asha',
      erasedAt: new Date(),
    });
    expect((await service.publicView(TOKEN)).customerName).toBeNull();
  });

  it('a malformed token is the 404 without a read', async () => {
    const { service, prisma } = setup();
    const body = await notFoundBody(service.publicView('short'));
    expect(body).toMatchObject({ code: 'ESTIMATE_LINK_NOT_FOUND' });
    expect(prisma.estimate.findUnique).not.toHaveBeenCalled();
  });

  it.each<[string, Opts]>([
    ['unknown', { row: null }],
    ['expired', { row: { shareExpiresAt: new Date(Date.now() - 1000) } }],
    ['revoked (no expiry)', { row: { shareExpiresAt: null } }],
    ['business deleted', { business: { status: 'deleted' } }],
    ['business suspended', { business: { status: 'suspended' } }],
    ['business gone', { business: null }],
  ])('%s: the same 404', async (_label, opts) => {
    const reference = await notFoundBody(setup().service.publicView('bad'));
    const body = await notFoundBody(setup(opts).service.publicView(TOKEN));
    expect(body).toEqual(reference);
  });
});
