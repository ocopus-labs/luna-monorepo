/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built prisma/tx mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('./receivables.service', () => ({ ReceivablesService: class {} }));

import { createHash } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import {
  hashStatementToken,
  newStatementToken,
  STATEMENT_TOKEN_PATTERN,
  statementLinkExpiry,
} from 'src/lib/receivables';
import { StatementLinkService, upiPayUri } from './statement-link.service';

/**
 * RX-69 statement link (the public `/s/<token>` page). Contracts:
 * - the token is 32 random bytes as 43-char base64url and only its SHA-256
 *   is stored; issuing revokes the customer's earlier live links as
 *   `replaced` first, through the caller's tx, scoped by business;
 * - every miss (malformed, unknown, revoked, expired, blocked business,
 *   erased/merged/inactive customer) is the SAME 404, so a link can't be
 *   probed; a cleared balance revokes the link (`cleared`) and 404s;
 * - the figures are exactly `ReceivablesService.customerDetail`'s, the
 *   open count bump is business-scoped, the UPI link appears only with UPI
 *   on and a VPA, and the response carries no phone or email.
 */

const B = 'biz-A';
const C = 'cust-1';
const LINK = 'link-1';
const DAY = 86_400_000;

const detail = (balance = '1250.50', overdue = '800.25') => ({
  asOf: '2026-11-05',
  receivable: { currency: 'INR', balance, overdue },
  openInvoices: [
    {
      label: 'INV2627/000001',
      kind: 'invoice',
      docDate: '2026-09-20',
      dueDate: '2026-10-01',
      outstanding: '800.25',
      daysPastDue: 35,
    },
    {
      label: 'INV2627/000002',
      kind: 'invoice',
      docDate: '2026-10-30',
      dueDate: '2026-11-30',
      outstanding: '450.25',
      daysPastDue: -25,
    },
  ],
});

interface Opts {
  link?: Record<string, unknown> | null;
  business?: Record<string, unknown> | null;
  customer?: Record<string, unknown> | null;
  detail?: ReturnType<typeof detail>;
}

function setup(o: Opts = {}) {
  const link =
    o.link === null
      ? null
      : {
          id: LINK,
          businessId: B,
          customerId: C,
          expiresAt: new Date(Date.now() + 5 * DAY),
          revokedAt: null,
          ...o.link,
        };
  const business =
    o.business === null
      ? null
      : {
          name: 'Kapda House',
          logo: null,
          status: 'active',
          settings: {},
          ...o.business,
        };
  const customer =
    o.customer === null
      ? null
      : {
          name: 'Priya',
          status: 'active',
          erasedAt: null,
          ...o.customer,
        };
  const prisma = {
    customerStatementLink: {
      findUnique: jest.fn(async (..._a: any[]) => link),
      updateMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
    },
    business: { findUnique: jest.fn(async (..._a: any[]) => business) },
    customer: { findFirst: jest.fn(async (..._a: any[]) => customer) },
  };
  const receivables = {
    customerDetail: jest.fn(async (..._a: any[]) => o.detail ?? detail()),
  };
  const service = new StatementLinkService(prisma as any, receivables as any);
  return { service, prisma, receivables };
}

const token = () => newStatementToken();

async function expectSameNotFound(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(NotFoundException);
  const body = (err as NotFoundException).getResponse() as Record<
    string,
    unknown
  >;
  expect(body.code).toBe('STATEMENT_LINK_NOT_FOUND');
  return body;
}

describe('statement link token', () => {
  it('is 43 base64url characters (32 random bytes) and never repeats', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = newStatementToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(STATEMENT_TOKEN_PATTERN.test(t)).toBe(true);
      expect(Buffer.from(t, 'base64url')).toHaveLength(32);
      seen.add(t);
    }
    expect(seen.size).toBe(200);
  });

  it('hashes to the hex SHA-256 of the token', () => {
    const t = newStatementToken();
    expect(hashStatementToken(t)).toBe(
      createHash('sha256').update(t).digest('hex'),
    );
    expect(hashStatementToken(t)).not.toContain(t);
  });

  it('expires `days` whole days after now', () => {
    const now = new Date('2026-11-05T10:00:00.000Z');
    expect(statementLinkExpiry(now, 14).toISOString()).toBe(
      '2026-11-19T10:00:00.000Z',
    );
  });
});

describe('StatementLinkService.issue', () => {
  it('revokes earlier live links as `replaced`, then stores only the hash, all on the passed tx and scoped by business', async () => {
    const { service, prisma } = setup();
    const order: string[] = [];
    const tx = {
      customerStatementLink: {
        updateMany: jest.fn(async (..._a: any[]) => {
          order.push('revoke');
          return { count: 2 };
        }),
        create: jest.fn(async (..._a: any[]) => {
          order.push('create');
          return { id: 'link-new' };
        }),
      },
    };
    const now = new Date('2026-11-05T10:00:00.000Z');
    const out = await service.issue(tx as any, {
      businessId: B,
      customerId: C,
      days: 14,
      createdBy: 'u-1',
      now,
    });

    expect(order).toEqual(['revoke', 'create']);
    expect(tx.customerStatementLink.updateMany).toHaveBeenCalledWith({
      where: { businessId: B, customerId: C, revokedAt: null },
      data: { revokedAt: now, revokedReason: 'replaced' },
    });
    const data = tx.customerStatementLink.create.mock.calls[0][0].data;
    expect(data).toEqual({
      businessId: B,
      customerId: C,
      tokenHash: hashStatementToken(out.token),
      expiresAt: new Date('2026-11-19T10:00:00.000Z'),
      createdBy: 'u-1',
    });
    expect(out.token).toMatch(STATEMENT_TOKEN_PATTERN);
    expect(
      JSON.stringify(tx.customerStatementLink.create.mock.calls),
    ).not.toContain(out.token);
    expect(out).toEqual({
      id: 'link-new',
      token: out.token,
      expiresAt: new Date('2026-11-19T10:00:00.000Z'),
    });
    // Nothing went through the top-level client.
    expect(prisma.customerStatementLink.updateMany).not.toHaveBeenCalled();
  });
});

describe('StatementLinkService.publicView: every miss is the same 404', () => {
  const cases: Array<[string, Opts, string?]> = [
    ['unknown hash', { link: null }],
    ['revoked link', { link: { revokedAt: new Date(Date.now() - DAY) } }],
    ['expired link', { link: { expiresAt: new Date(Date.now() - 1000) } }],
    ['missing business', { business: null }],
    ['deleted business', { business: { status: 'deleted' } }],
    ['suspended business', { business: { status: 'suspended' } }],
    ['missing customer', { customer: null }],
    ['erased customer', { customer: { erasedAt: new Date() } }],
    ['merged customer', { customer: { status: 'merged' } }],
    ['inactive customer', { customer: { status: 'inactive' } }],
  ];

  it('a malformed token is refused without a lookup', async () => {
    const { service, prisma } = setup();
    const messages = new Set<unknown>();
    for (const bad of [
      '',
      'short',
      `${token()}x`,
      token().replace(/^./, '!'),
      '../../etc',
    ]) {
      messages.add((await expectSameNotFound(service.publicView(bad))).message);
    }
    expect(prisma.customerStatementLink.findUnique).not.toHaveBeenCalled();
    expect(messages.size).toBe(1);
  });

  it.each(cases)(
    '%s → STATEMENT_LINK_NOT_FOUND with the one message',
    async (_n, opts) => {
      const reference = await expectSameNotFound(
        setup({ link: null }).service.publicView(token()),
      );
      const { service, receivables, prisma } = setup(opts);
      const body = await expectSameNotFound(service.publicView(token()));
      expect(body).toEqual(reference);
      expect(receivables.customerDetail).not.toHaveBeenCalled();
      // A miss never counts as an open.
      expect(prisma.customerStatementLink.updateMany).not.toHaveBeenCalled();
    },
  );

  it('looks the link up by the hash of the token only', async () => {
    const { service, prisma } = setup();
    const t = token();
    await service.publicView(t);
    expect(
      prisma.customerStatementLink.findUnique.mock.calls[0][0].where,
    ).toEqual({
      tokenHash: hashStatementToken(t),
    });
    // The customer read is scoped by the link's business.
    expect(prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: C,
      businessId: B,
    });
  });

  it.each(['0.00', '-150.00'])(
    'a balance of %s revokes the link as `cleared` and 404s',
    async (bal) => {
      const { service, prisma } = setup({ detail: detail(bal, '0.00') });
      await expectSameNotFound(service.publicView(token()));
      expect(prisma.customerStatementLink.updateMany).toHaveBeenCalledTimes(1);
      const call = prisma.customerStatementLink.updateMany.mock.calls[0][0];
      expect(call.where).toEqual({ id: LINK, businessId: B, revokedAt: null });
      expect(call.data).toMatchObject({ revokedReason: 'cleared' });
      expect(call.data.revokedAt).toBeInstanceOf(Date);
    },
  );
});

describe('StatementLinkService.publicView: success', () => {
  it('quotes customerDetail exactly, bumps the open count scoped by business, no contact details', async () => {
    const expiresAt = new Date('2026-11-19T10:00:00.000Z');
    const { service, prisma, receivables } = setup({
      link: {
        expiresAt: new Date(Math.max(expiresAt.getTime(), Date.now() + DAY)),
      },
    });
    const view = await service.publicView(token());

    expect(receivables.customerDetail).toHaveBeenCalledWith(B, C);
    expect(view.balance).toBe('1250.50');
    expect(view.overdue).toBe('800.25');
    expect(view.currency).toBe('INR');
    expect(view.asOf).toBe('2026-11-05');
    expect(view.openBills).toEqual([
      {
        label: 'INV2627/000001',
        kind: 'invoice',
        docDate: '2026-09-20',
        dueDate: '2026-10-01',
        outstanding: '800.25',
        daysPastDue: 35,
      },
      {
        label: 'INV2627/000002',
        kind: 'invoice',
        docDate: '2026-10-30',
        dueDate: '2026-11-30',
        outstanding: '450.25',
        daysPastDue: 0, // not yet due shows as 0, never negative
      },
    ]);
    expect(view.business).toEqual({ name: 'Kapda House', logo: null });
    expect(view.customer).toEqual({ name: 'Priya' });

    expect(prisma.customerStatementLink.updateMany).toHaveBeenCalledTimes(1);
    const bump = prisma.customerStatementLink.updateMany.mock.calls[0][0];
    expect(bump.where).toEqual({ id: LINK, businessId: B });
    expect(bump.data.openCount).toEqual({ increment: 1 });
    expect(bump.data.lastOpenedAt).toBeInstanceOf(Date);

    // No contact details read or returned.
    expect(prisma.customer.findFirst.mock.calls[0][0].select).toEqual({
      name: true,
      status: true,
      erasedAt: true,
    });
    const json = JSON.stringify(view);
    expect(json).not.toMatch(/phone|email/i);
    expect(view.upiPayUrl).toBeNull();
  });

  it('offers upi://pay for the balance only with UPI on and a VPA', async () => {
    const on = setup({
      business: {
        settings: {
          upi: { enabled: true, vpa: 'kapda@okhdfc', merchantName: 'Kapda' },
        },
      },
    });
    const url = (await on.service.publicView(token())).upiPayUrl;
    expect(url.startsWith('upi://pay?')).toBe(true);
    const q = new URLSearchParams(url.slice('upi://pay?'.length));
    expect(q.get('am')).toBe('1250.50');
    expect(q.get('pa')).toBe('kapda@okhdfc');
    expect(q.get('pn')).toBe('Kapda');
    expect(q.get('cu')).toBe('INR');

    for (const settings of [
      { upi: { enabled: false, vpa: 'kapda@okhdfc' } },
      { upi: { enabled: 'true', vpa: 'kapda@okhdfc' } },
      { upi: { enabled: true, vpa: '   ' } },
      { upi: { enabled: true } },
      { upi: { enabled: true, vpa: 42 } },
      {},
      null,
    ]) {
      const { service } = setup({ business: { settings } });
      expect((await service.publicView(token())).upiPayUrl).toBeNull();
    }
  });

  it('upiPayUri gives no link for a business outside INR (UPI moves rupees only)', () => {
    expect(
      upiPayUri(
        { upi: { enabled: true, vpa: 'a@b' } },
        {
          businessName: 'Shop',
          amount: '10.00',
          note: 'n',
          currency: 'AED',
        },
      ),
    ).toBeNull();
  });

  it('upiPayUri falls back to the business name and caps the note at 50 chars', () => {
    const url = upiPayUri(
      { upi: { enabled: true, vpa: ' a@b ' } },
      {
        businessName: 'Shop',
        amount: '10.00',
        note: 'x'.repeat(80),
        currency: 'INR',
      },
    );
    const q = new URLSearchParams(url.slice('upi://pay?'.length));
    expect(q.get('pa')).toBe('a@b');
    expect(q.get('pn')).toBe('Shop');
    expect(q.get('tn')).toHaveLength(50);
  });
});
