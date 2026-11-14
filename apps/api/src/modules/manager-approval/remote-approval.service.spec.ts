/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built async mocks are untyped */
// Remote manager approval (BE-NAT-01, NAT-08) on small in-memory tables.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { REMOTE_APPROVAL_LIMITS } from '@ocopus/domain';
import { APPROVAL_REQUESTED_EVENT } from 'src/lib/events/push.events';
import { MANAGER_APPROVAL_CHANGED_EVENT } from 'src/lib/events/manager-approval.events';
import {
  RemoteApprovalService,
  effectiveStatus,
  reauthMethodsFor,
  type ReauthEvidence,
  type RemoteApprover,
} from './remote-approval.service';
import {
  APPROVAL_TTL_MS,
  consumeManagerApproval,
  consumeOrderActionApproval,
  findUsableManagerApproval,
} from './manager-approval.tokens';

type Row = Record<string, any>;

const T0 = new Date('2026-10-14T08:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('gt' in v) return row[k] > v.gt;
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
      return false;
    }
    if (v === null) return row[k] === null || row[k] === undefined;
    return row[k] === v;
  });
}

function world() {
  const requests: Row[] = [];
  const approvals: Row[] = [];
  const audit: Row[] = [];
  const emitted: { event: string; payload: any }[] = [];
  const orders: Row[] = [
    {
      id: 'o-open',
      businessId: 'r-1',
      status: 'active',
      deletedAt: null,
      pricing: { subtotal: 1180 },
      items: [
        { id: 'line-naan', name: 'Butter Naan', quantity: 4 },
        { id: 'line-chai', name: 'Chai', quantity: 1 },
      ],
    },
    {
      id: 'o-paid',
      businessId: 'r-1',
      status: 'completed',
      deletedAt: null,
      pricing: { subtotal: 500 },
    },
    {
      id: 'o-other',
      businessId: 'r-2',
      status: 'active',
      deletedAt: null,
      pricing: { subtotal: 900 },
    },
  ];
  const users = new Map([
    ['u-staff', 'Sam'],
    ['u-owner', 'Olivia'],
    ['u-mgr', 'Meera'],
  ]);
  let seq = 0;
  const prisma: any = {
    managerApprovalRequest: {
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `mar-${++seq}`,
          createdAt: T0,
          decidedByUserId: null,
          decidedByMemberId: null,
          decidedAt: null,
          claimedAt: null,
          approvalId: null,
          ...data,
        };
        requests.push(row);
        return row;
      }),
      count: jest.fn(
        async ({ where }: any) =>
          requests.filter((r) => matches(r, where)).length,
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          requests.find((r) => matches(r, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        requests.filter((r) => matches(r, where)),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = requests.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      }),
    },
    managerApproval: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `ma-${++seq}`, usedAt: null, ...data };
        approvals.push(row);
        return row;
      }),
      findUnique: jest.fn(
        async ({ where }: any) =>
          approvals.find((a) => a.tokenHash === where.tokenHash) ?? null,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = approvals.filter((a) => matches(a, where));
        for (const a of hit) Object.assign(a, data);
        return { count: hit.length };
      }),
    },
    order: {
      findFirst: jest.fn(
        async ({ where }: any) => orders.find((o) => matches(o, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        orders
          .filter((o) => matches(o, where))
          .map((o) => ({
            ...o,
            orderNumber: 'ORD-1',
            pricing: { subtotal: 1180 },
            currency: 'INR',
          })),
      ),
    },
    user: {
      findUnique: jest.fn(async ({ where }: any) =>
        users.has(where.id) ? { name: users.get(where.id) } : null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        (where.id.in as string[]).map((id) => ({ id, name: users.get(id) })),
      ),
    },
  };
  const members: Row[] = [
    {
      id: 'bu-owner',
      businessId: 'r-1',
      userId: 'u-owner',
      role: 'restaurant_owner',
      status: 'active',
    },
    {
      id: 'bu-mgr',
      businessId: 'r-1',
      userId: 'u-mgr',
      role: 'manager',
      status: 'active',
    },
  ];
  prisma.businessUser = {
    findFirst: jest.fn(
      async ({ where }: any) => members.find((m) => matches(m, where)) ?? null,
    ),
  };
  // The password brake counts this user's REAUTH_FAILED refusals.
  prisma.auditLog = {
    count: jest.fn(
      async ({ where }: any) =>
        audit.filter(
          (a) =>
            a.action === where.action &&
            a.userId === where.userId &&
            a.details?.code === where.details.equals,
        ).length,
    ),
  };
  prisma.$executeRaw = jest.fn(async () => 0);
  prisma.$transaction = jest.fn(async (fn: (tx: any) => any) => fn(prisma));
  const auditLog: any = {
    create: jest.fn(async (...args: any[]) => {
      audit.push({
        userId: args[1],
        action: args[2],
        resourceId: args[4],
        details: args[5],
      });
    }),
  };
  const events: any = {
    emit: jest.fn((event: string, payload: any) => {
      emitted.push({ event, payload });
      return true;
    }),
  };
  class TestService extends RemoteApprovalService {
    password = 'correct horse';
    protected async verifyPassword(_userId: string, password: string) {
      return password === this.password;
    }
  }
  const svc = new TestService(prisma, auditLog, events, {} as any);
  return { svc, prisma, requests, approvals, audit, emitted, members };
}

const OWNER: RemoteApprover = {
  userId: 'u-owner',
  role: 'restaurant_owner',
  memberId: 'bu-owner',
};
const MGR: RemoteApprover = {
  userId: 'u-mgr',
  role: 'manager',
  memberId: 'bu-mgr',
};

/** A browser session signed in an hour ago: only the password works. */
const OLD_SESSION: ReauthEvidence = {
  session: { createdAt: at(-3_600_000), deviceId: null },
  device: null,
};
/** The owner's own phone, signed in a week ago, session bound to it. */
const OWNER_PHONE: ReauthEvidence = {
  session: { createdAt: at(-7 * 86_400_000), deviceId: 'dev-owner' },
  device: {
    id: 'dev-owner',
    businessId: null,
    userId: 'u-owner',
    kind: 'personal',
    mode: null,
  },
};

const DISCOUNT = { type: 'percentage' as const, value: 15 };

async function pending(w: ReturnType<typeof world>, over: Row = {}) {
  return w.svc.create(
    'r-1',
    'u-staff',
    // A new sale sends the till's quoted subtotal (₹40 here).
    { discount: DISCOUNT, subtotal: 40, ...over },
    undefined,
    T0,
  );
}

describe('reauthMethodsFor (brief §7.2)', () => {
  it('a session bound to the approver’s own personal device can use `device`', () => {
    expect(reauthMethodsFor('u-owner', OWNER_PHONE, T0)).toEqual([
      'device',
      'password',
    ]);
  });

  it('never `device` for a shared till, someone else’s phone, or a session not bound to it', () => {
    const shared = {
      ...OWNER_PHONE,
      device: { ...OWNER_PHONE.device!, kind: 'shared' as const, userId: null },
    };
    expect(reauthMethodsFor('u-owner', shared, T0)).not.toContain('device');
    expect(reauthMethodsFor('u-mgr', OWNER_PHONE, T0)).not.toContain('device');
    const cookie = {
      ...OWNER_PHONE,
      session: { createdAt: at(-1000), deviceId: null },
    };
    expect(reauthMethodsFor('u-owner', cookie, T0)).toEqual([
      'session',
      'password',
    ]);
  });

  it('`session` only within five minutes of signing in', () => {
    const fresh: ReauthEvidence = {
      session: { createdAt: at(-REMOTE_APPROVAL_LIMITS.reauthWindowMs + 1000) },
      device: null,
    };
    expect(reauthMethodsFor('u-owner', fresh, T0)).toEqual([
      'session',
      'password',
    ]);
    expect(reauthMethodsFor('u-owner', OLD_SESSION, T0)).toEqual(['password']);
  });
});

describe('effectiveStatus', () => {
  it('reads a pending or unclaimed approved row past its deadline as expired', () => {
    expect(
      effectiveStatus(
        { status: 'pending', expiresAt: at(-1), claimedAt: null },
        T0,
      ),
    ).toBe('expired');
    expect(
      effectiveStatus(
        { status: 'approved', expiresAt: at(-1), claimedAt: null },
        T0,
      ),
    ).toBe('expired');
    expect(
      effectiveStatus(
        { status: 'approved', expiresAt: at(-1), claimedAt: at(-5) },
        T0,
      ),
    ).toBe('approved');
    expect(
      effectiveStatus(
        { status: 'denied', expiresAt: at(-1), claimedAt: null },
        T0,
      ),
    ).toBe('denied');
  });
});

describe('RemoteApprovalService: the till asks', () => {
  it('creates a pending request for the exact discount, audits it, and emits E8 and the room event (ids only)', async () => {
    const w = world();
    const r = await pending(w);
    expect(r).toEqual({
      id: 'mar-1',
      status: 'pending',
      expiresAt: at(REMOTE_APPROVAL_LIMITS.requestTtlMs),
    });
    expect(w.requests[0]).toMatchObject({
      businessId: 'r-1',
      requestedByUserId: 'u-staff',
      discountType: 'percentage',
      discountValue: 15,
      orderId: null,
      subtotal: 40,
      // 15% of ₹40: the cap the token will carry.
      maxAmount: 6,
    });
    expect(w.audit.map((a) => a.action)).toEqual([
      'manager_approval.remote_requested',
    ]);
    const push = w.emitted.find((e) => e.event === APPROVAL_REQUESTED_EVENT)!;
    expect(push.payload).toMatchObject({
      businessId: 'r-1',
      requestId: 'mar-1',
      actorUserId: 'u-staff',
    });
    expect(Object.keys(push.payload)).not.toContain('discount');
    const room = w.emitted.find(
      (e) => e.event === MANAGER_APPROVAL_CHANGED_EVENT,
    )!;
    expect(room.payload).toEqual({
      businessId: 'r-1',
      requestId: 'mar-1',
      status: 'pending',
    });
  });

  it('refuses an order of another business (404) or a closed one (409)', async () => {
    const w = world();
    await expect(pending(w, { orderId: 'o-other' })).rejects.toThrow(
      'Order not found',
    );
    await expect(pending(w, { orderId: 'o-paid' })).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_ORDER_CLOSED' },
    });
  });

  it('caps open requests per cashier', async () => {
    const w = world();
    for (let i = 0; i < REMOTE_APPROVAL_LIMITS.maxOpenPerRequester; i++)
      await pending(w);
    await expect(pending(w)).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_LIMIT' },
    });
  });

  it('only the requester sees or cancels their request', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.getOwn('r-1', 'u-mgr', 'mar-1', T0),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_NOT_FOUND' },
    });
    await expect(
      w.svc.getOwn('r-2', 'u-staff', 'mar-1', T0),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_NOT_FOUND' },
    });
    await expect(
      w.svc.cancel('r-1', 'u-staff', 'mar-1', undefined, T0),
    ).resolves.toEqual({
      id: 'mar-1',
      status: 'cancelled',
    });
    // Idempotent, and a cancelled request can't be approved.
    await expect(
      w.svc.cancel('r-1', 'u-staff', 'mar-1', undefined, T0),
    ).resolves.toMatchObject({
      status: 'cancelled',
    });
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'MANAGER_APPROVAL_REQUEST_CLOSED',
        details: { status: 'cancelled' },
      },
    });
  });
});

describe('RemoteApprovalService: approving needs fresh re-auth', () => {
  it('403 REAUTH_REQUIRED (audited, listing the methods) without proof; nothing changes', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.approve('r-1', OWNER, 'mar-1', {}, OLD_SESSION, undefined, T0),
    ).rejects.toMatchObject({
      response: { code: 'REAUTH_REQUIRED', details: { methods: ['password'] } },
    });
    // Claiming `device` from a browser doesn't work either.
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({ response: { code: 'REAUTH_REQUIRED' } });
    expect(w.requests[0].status).toBe('pending');
    expect(
      w.audit.filter(
        (a) => a.action === 'manager_approval.remote_reauth_refused',
      ),
    ).toHaveLength(2);
  });

  it('a wrong password is 403 REAUTH_FAILED; the right one approves', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'password', password: 'nope' } },
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({ response: { code: 'REAUTH_FAILED' } });
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'password', password: 'correct horse' } },
        OLD_SESSION,
        undefined,
        at(1000),
      ),
    ).resolves.toMatchObject({ id: 'mar-1', status: 'approved' });
    expect(w.requests[0]).toMatchObject({
      decidedVia: 'password',
      decidedByUserId: 'u-owner',
    });
    // No password lands in the audit trail.
    expect(JSON.stringify(w.audit)).not.toContain('correct horse');
  });

  it('device re-auth approves, records the device, restarts the window for the claim, and audits', async () => {
    const w = world();
    await pending(w);
    const r = await w.svc.approve(
      'r-1',
      OWNER,
      'mar-1',
      { reauth: { method: 'device' } },
      OWNER_PHONE,
      undefined,
      at(30_000),
    );
    expect(r).toEqual({
      id: 'mar-1',
      status: 'approved',
      decidedAt: at(30_000),
    });
    expect(w.requests[0]).toMatchObject({
      status: 'approved',
      decidedByMemberId: 'bu-owner',
      decidedVia: 'device',
      decidedDeviceId: 'dev-owner',
      expiresAt: at(30_000 + REMOTE_APPROVAL_LIMITS.claimTtlMs),
    });
    const a = w.audit.find(
      (x) => x.action === 'manager_approval.remote_approved',
    )!;
    expect(a.details).toMatchObject({
      requestedBy: 'u-staff',
      via: 'device',
      deviceId: 'dev-owner',
      discountValue: 15,
    });
    expect(w.emitted.at(-1)!.payload).toEqual({
      businessId: 'r-1',
      requestId: 'mar-1',
      status: 'approved',
    });
  });

  it('is idempotent for the same approver and 409 for anyone else', async () => {
    const w = world();
    await pending(w);
    await w.svc.approve(
      'r-1',
      OWNER,
      'mar-1',
      { reauth: { method: 'device' } },
      OWNER_PHONE,
      undefined,
      T0,
    );
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        at(1000),
      ),
    ).resolves.toMatchObject({ status: 'approved' });
    await expect(
      w.svc.approve(
        'r-1',
        MGR,
        'mar-1',
        { reauth: { method: 'password', password: 'correct horse' } },
        OLD_SESSION,
        undefined,
        at(1000),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      w.svc.deny('r-1', MGR, 'mar-1', undefined, at(1000)),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_CLOSED' },
    });
    expect(
      w.audit.filter((a) => a.action === 'manager_approval.remote_approved'),
    ).toHaveLength(1);
  });

  it('refuses an expired request, the requester themselves, and below-manager roles', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        at(REMOTE_APPROVAL_LIMITS.requestTtlMs + 1),
      ),
    ).rejects.toMatchObject({ response: { details: { status: 'expired' } } });
    await expect(
      w.svc.approve(
        'r-1',
        { userId: 'u-staff', role: 'manager', memberId: null },
        'mar-1',
        {},
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_SELF' } });
    await expect(
      w.svc.approve(
        'r-1',
        { userId: 'u-x', role: 'staff', memberId: null },
        'mar-1',
        {},
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      w.svc.approve(
        'r-2',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_NOT_FOUND' },
    });
  });

  it('refuses when the bound order closed in the meantime', async () => {
    const w = world();
    await pending(w, { orderId: 'o-open' });
    // The order was paid before the owner decided.
    (await w.prisma.order.findFirst({ where: { id: 'o-open' } })).status =
      'completed';
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_ORDER_CLOSED' },
    });
    expect(w.requests[0].status).toBe('pending');
  });

  it('caps remote approvals per approver per day (R-N13)', async () => {
    const w = world();
    for (
      let i = 0;
      i < REMOTE_APPROVAL_LIMITS.maxApprovalsPerApproverPerDay;
      i++
    ) {
      w.requests.push({
        id: `old-${i}`,
        businessId: 'r-1',
        status: 'approved',
        decidedByUserId: 'u-owner',
        decidedAt: at(-3_600_000),
      });
    }
    await pending(w);
    const id = w.requests.at(-1)!.id;
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        id,
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_LIMIT' },
    });
  });

  it('deny needs no re-auth, is audited and idempotent', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.deny('r-1', MGR, 'mar-1', undefined, T0),
    ).resolves.toMatchObject({ status: 'denied' });
    await expect(
      w.svc.deny('r-1', MGR, 'mar-1', undefined, T0),
    ).resolves.toMatchObject({ status: 'denied' });
    expect(
      w.audit.filter((a) => a.action === 'manager_approval.remote_denied'),
    ).toHaveLength(1);
    await expect(
      w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, T0),
    ).rejects.toMatchObject({
      response: { details: { status: 'denied' } },
    });
  });

  it('lists only pending, unexpired requests of this business, with server order values', async () => {
    const w = world();
    await pending(w, { orderId: 'o-open' });
    await pending(w);
    w.requests.push({
      id: 'x',
      businessId: 'r-2',
      status: 'pending',
      expiresAt: at(60_000),
      requestedByUserId: 'u-x',
    });
    const list = await w.svc.listPending('r-1', 'u-owner', T0);
    expect(list.map((r) => r.id).sort()).toEqual(['mar-1', 'mar-2']);
    const bound = list.find((r) => r.id === 'mar-1')!;
    expect(bound).toMatchObject({
      // 15% of the server subtotal 1180, for the approver to read.
      discount: { type: 'percentage', value: 15, amount: 177 },
      requestedBy: { userId: 'u-staff', name: 'Sam' },
      order: { id: 'o-open', subtotal: 1180, currency: 'INR' },
      own: false,
    });
    // The bound order's server subtotal wins over anything the till sends.
    expect(bound).toMatchObject({ subtotal: 1180, subtotalSource: 'order' });
    expect(list.find((r) => r.id === 'mar-2')).toMatchObject({
      discount: { amount: 6 },
      subtotal: 40,
      subtotalSource: 'till',
    });
    expect(
      await w.svc.listPending(
        'r-1',
        'u-owner',
        at(REMOTE_APPROVAL_LIMITS.requestTtlMs + 1),
      ),
    ).toEqual([]);
  });
});

describe('RemoteApprovalService: the till claims a single-use token (money path)', () => {
  async function approved(w: ReturnType<typeof world>, over: Row = {}) {
    await pending(w, over);
    await w.svc.approve(
      'r-1',
      OWNER,
      'mar-1',
      { reauth: { method: 'device' } },
      OWNER_PHONE,
      undefined,
      T0,
    );
  }

  it('issues the PIN path’s token once: bound to the cashier and the exact discount, consumed once by the order transaction', async () => {
    const w = world();
    await approved(w);
    const grant = await w.svc.claim(
      'r-1',
      'u-staff',
      'mar-1',
      undefined,
      at(5000),
    );
    expect(grant.approver).toEqual({ memberId: 'bu-owner', name: 'Olivia' });
    expect(w.approvals[0]).toMatchObject({
      businessId: 'r-1',
      approverUserId: 'u-owner',
      requestedByUserId: 'u-staff',
      action: 'discount',
      discountType: 'percentage',
      discountValue: 15,
    });
    // Only the hash is stored, never the token.
    expect(JSON.stringify(w.approvals)).not.toContain(grant.approvalToken);
    expect(w.requests[0].approvalId).toBe(w.approvals[0].id);

    // A different discount, cashier or business can't use it.
    const base = {
      businessId: 'r-1',
      token: grant.approvalToken,
      requestedByUserId: 'u-staff',
      discountAmount: 6,
    };
    expect(Number(w.approvals[0].maxAmount)).toBe(6);
    await expect(
      findUsableManagerApproval(
        w.prisma,
        { ...base, discount: { type: 'percentage', value: 25 } },
        at(6000),
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
    await expect(
      findUsableManagerApproval(
        w.prisma,
        { ...base, requestedByUserId: 'u-mgr', discount: DISCOUNT },
        at(6000),
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
    await expect(
      findUsableManagerApproval(
        w.prisma,
        { ...base, businessId: 'r-2', discount: DISCOUNT },
        at(6000),
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });

    // The cart grew after the approval: the same 15% is now worth more than
    // the ₹6 the owner approved, so the order route refuses it.
    await expect(
      consumeManagerApproval(
        w.prisma,
        { ...base, discountAmount: 7.5, discount: DISCOUNT, orderId: 'o-new' },
        at(6000),
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_AMOUNT_EXCEEDED' },
    });
    // A caller that doesn't price the discount is refused too (fail closed).
    const { discountAmount: _unpriced, ...unpriced } = base;
    await expect(
      findUsableManagerApproval(
        w.prisma,
        { ...unpriced, discount: DISCOUNT },
        at(6000),
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_AMOUNT_EXCEEDED' },
    });

    // The order transaction consumes it once.
    await expect(
      consumeManagerApproval(
        w.prisma,
        { ...base, discount: DISCOUNT, orderId: 'o-new' },
        at(6000),
      ),
    ).resolves.toMatchObject({ approverUserId: 'u-owner' });
    await expect(
      consumeManagerApproval(
        w.prisma,
        { ...base, discount: DISCOUNT, orderId: 'o-new' },
        at(7000),
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });

    const granted = w.audit.find(
      (a) => a.action === 'manager_approval.granted',
    )!;
    expect(granted.details).toMatchObject({
      remote: true,
      requestId: 'mar-1',
      requestedBy: 'u-staff',
    });
  });

  it('a second claim is 409 (never a second token), and only the requester may claim', async () => {
    const w = world();
    await approved(w);
    await expect(
      w.svc.claim('r-1', 'u-mgr', 'mar-1', undefined, at(1000)),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_REQUEST_NOT_FOUND' },
    });
    await w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, at(1000));
    await expect(
      w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, at(2000)),
    ).rejects.toMatchObject({
      response: {
        code: 'MANAGER_APPROVAL_REQUEST_CLOSED',
        details: { status: 'claimed' },
      },
    });
    expect(w.approvals).toHaveLength(1);
  });

  it('an approval not claimed in time expires; a pending one can’t be claimed', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, T0),
    ).rejects.toMatchObject({
      response: { details: { status: 'pending' } },
    });
    await w.svc.approve(
      'r-1',
      OWNER,
      'mar-1',
      { reauth: { method: 'device' } },
      OWNER_PHONE,
      undefined,
      T0,
    );
    await expect(
      w.svc.claim(
        'r-1',
        'u-staff',
        'mar-1',
        undefined,
        at(REMOTE_APPROVAL_LIMITS.claimTtlMs + 1),
      ),
    ).rejects.toMatchObject({ response: { details: { status: 'expired' } } });
    expect(w.approvals).toHaveLength(0);
  });

  it('a token bound to an order is valid for that order only', async () => {
    const w = world();
    await approved(w, { orderId: 'o-open' });
    const grant = await w.svc.claim(
      'r-1',
      'u-staff',
      'mar-1',
      undefined,
      at(1000),
    );
    const req = {
      businessId: 'r-1',
      token: grant.approvalToken,
      requestedByUserId: 'u-staff',
      discount: DISCOUNT,
      discountAmount: 177,
    };
    await expect(
      consumeManagerApproval(
        w.prisma,
        { ...req, orderId: 'o-elsewhere' },
        at(2000),
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
    await expect(
      consumeManagerApproval(w.prisma, { ...req, orderId: 'o-open' }, at(2000)),
    ).resolves.toBeTruthy();
  });
});

describe('RemoteApprovalService: review hardening', () => {
  it('refuses a percentage over 100, a percentage with no subtotal, and a fixed amount over the subtotal', async () => {
    const w = world();
    await expect(
      pending(w, { discount: { type: 'percentage', value: 150 } }),
    ).rejects.toThrow('at most 100%');
    await expect(
      w.svc.create('r-1', 'u-staff', { discount: DISCOUNT }, undefined, T0),
    ).rejects.toThrow('cart subtotal');
    await expect(
      pending(w, { discount: { type: 'fixed', value: 50 } }),
    ).rejects.toThrow('more than the subtotal');
    // A fixed amount needs no subtotal: the cap is the amount itself.
    await w.svc.create(
      'r-1',
      'u-staff',
      { discount: { type: 'fixed', value: 30 } },
      undefined,
      T0,
    );
    expect(Number(w.requests[0].maxAmount)).toBe(30);
  });

  it('a support (impersonation) session can only offer the password', () => {
    const support: ReauthEvidence = {
      session: {
        createdAt: at(-1000),
        deviceId: null,
        impersonatedBy: 'admin-1',
      },
      device: null,
    };
    expect(reauthMethodsFor('u-owner', support, T0)).toEqual(['password']);
  });

  it('an approver without a membership here (franchise fallback) can’t approve remotely', async () => {
    const w = world();
    await pending(w);
    await expect(
      w.svc.approve(
        'r-1',
        { userId: 'u-fo', role: 'franchise_owner', memberId: null },
        'mar-1',
        { reauth: { method: 'password', password: 'correct horse' } },
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_NOT_MEMBER' },
    });
  });

  it('a manager demoted between approving and the claim voids the approval', async () => {
    const w = world();
    await pending(w);
    await w.svc.approve(
      'r-1',
      MGR,
      'mar-1',
      { reauth: { method: 'password', password: 'correct horse' } },
      OLD_SESSION,
      undefined,
      T0,
    );
    w.members.find((m) => m.id === 'bu-mgr')!.role = 'staff';
    await expect(
      w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, at(1000)),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_NOT_MEMBER' },
    });
    expect(w.approvals).toHaveLength(0);
  });

  it('stops offering the password after five wrong ones', async () => {
    const w = world();
    await pending(w);
    for (let i = 0; i < 5; i++) {
      await expect(
        w.svc.approve(
          'r-1',
          OWNER,
          'mar-1',
          { reauth: { method: 'password', password: `wrong-${i}` } },
          OLD_SESSION,
          undefined,
          T0,
        ),
      ).rejects.toMatchObject({ response: { code: 'REAUTH_FAILED' } });
    }
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'password', password: 'correct horse' } },
        OLD_SESSION,
        undefined,
        T0,
      ),
    ).rejects.toMatchObject({
      response: { code: 'REAUTH_REQUIRED', details: { methods: [] } },
    });
    // The phone still works.
    await expect(
      w.svc.approve(
        'r-1',
        OWNER,
        'mar-1',
        { reauth: { method: 'device' } },
        OWNER_PHONE,
        undefined,
        T0,
      ),
    ).resolves.toMatchObject({ status: 'approved' });
  });
});

describe('RemoteApprovalService: order actions from a phone (CQ-11, money path)', () => {
  const VOID = {
    action: 'void_after_kot' as const,
    orderId: 'o-open',
    itemId: 'line-naan',
  };

  async function claimed(w: ReturnType<typeof world>, dto: Row) {
    await w.svc.create('r-1', 'u-staff', dto, undefined, T0);
    await w.svc.approve(
      'r-1',
      OWNER,
      'mar-1',
      { reauth: { method: 'device' } },
      OWNER_PHONE,
      undefined,
      T0,
    );
    return w.svc.claim('r-1', 'u-staff', 'mar-1', undefined, at(1000));
  }

  it('stores a void request bound to its order, line and units, with no discount or amount, and audits ids only', async () => {
    const w = world();
    await w.svc.create(
      'r-1',
      'u-staff',
      { ...VOID, quantity: 2 },
      undefined,
      T0,
    );
    expect(w.requests[0]).toMatchObject({
      action: 'void_after_kot',
      orderId: 'o-open',
      itemId: 'line-naan',
      approvedQuantity: 2,
      discountType: 'none',
      discountValue: 0,
      subtotal: null,
      maxAmount: null,
    });
    const asked = w.audit.find(
      (a) => a.action === 'manager_approval.remote_requested',
    );
    expect(asked?.details).toEqual({
      action: 'void_after_kot',
      itemId: 'line-naan',
      quantity: 2,
      orderId: 'o-open',
    });
    expect(w.emitted.map((e) => e.event)).toContain(APPROVAL_REQUESTED_EVENT);
  });

  it('refuses a void with no line, a line not on the order, all of a line as a part, a line on a cancel, and an action with no order', async () => {
    const w = world();
    const ask = (dto: Row) =>
      w.svc.create('r-1', 'u-staff', dto, undefined, T0);
    await expect(ask({ ...VOID, itemId: undefined })).rejects.toThrow(
      'itemId is required',
    );
    await expect(ask({ ...VOID, itemId: 'line-gone' })).rejects.toThrow(
      'Order item not found',
    );
    await expect(ask({ ...VOID, quantity: 4 })).rejects.toThrow(
      'fewer than the line holds',
    );
    await expect(
      ask({ action: 'cancel_order', orderId: 'o-open', itemId: 'line-naan' }),
    ).rejects.toThrow('itemId is only for a void');
    await expect(
      ask({ action: 'cancel_order', orderId: 'o-open', quantity: 1 }),
    ).rejects.toThrow('quantity is only for a void');
    await expect(ask({ action: 'cancel_order' })).rejects.toThrow(
      'orderId is required',
    );
    await expect(
      ask({ action: 'cancel_order', orderId: 'o-paid' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      ask({ action: 'cancel_order', orderId: 'o-other' }),
    ).rejects.toThrow('Order not found');
    // A discount request still needs its discount.
    await expect(ask({ subtotal: 40 })).rejects.toThrow('discount is required');
    expect(w.requests).toHaveLength(0);
  });

  it('the owner sees what the void takes off, by the line name, and no discount', async () => {
    const w = world();
    await w.svc.create(
      'r-1',
      'u-staff',
      { ...VOID, quantity: 1 },
      undefined,
      T0,
    );
    const [r] = await w.svc.listPending('r-1', 'u-owner', T0);
    expect(r).toMatchObject({
      action: 'void_after_kot',
      discount: null,
      item: {
        id: 'line-naan',
        name: 'Butter Naan',
        quantity: 1,
        lineQuantity: 4,
      },
      order: { id: 'o-open' },
    });
  });

  it('the claimed token voids exactly that line and units on that order, once, for that cashier, until it expires', async () => {
    const w = world();
    const grant = await claimed(w, { ...VOID, quantity: 1 });
    expect(w.approvals[0]).toMatchObject({
      action: 'void_after_kot',
      orderId: 'o-open',
      itemId: 'line-naan',
      approvedQuantity: 1,
      discountType: 'none',
      approverUserId: 'u-owner',
      requestedByUserId: 'u-staff',
    });
    const req = {
      businessId: 'r-1',
      token: grant.approvalToken,
      requestedByUserId: 'u-staff',
      action: 'void_after_kot' as const,
      orderId: 'o-open',
      itemId: 'line-naan',
      quantity: 1,
    };
    const refused = { response: { code: 'MANAGER_APPROVAL_EXPIRED' } };
    for (const wrong of [
      { quantity: 2 },
      { quantity: undefined },
      { itemId: 'line-chai' },
      { orderId: 'o-elsewhere' },
      { action: 'cancel_order' as const, itemId: undefined },
      { requestedByUserId: 'u-mgr' },
      { businessId: 'r-2' },
    ]) {
      await expect(
        consumeOrderActionApproval(w.prisma, { ...req, ...wrong }, at(2000)),
      ).rejects.toMatchObject(refused);
    }
    // Never usable as a discount approval.
    await expect(
      findUsableManagerApproval(
        w.prisma,
        {
          businessId: 'r-1',
          token: grant.approvalToken,
          requestedByUserId: 'u-staff',
          discount: { type: 'fixed', value: 0 },
          discountAmount: 0,
        },
        at(2000),
      ),
    ).rejects.toMatchObject(refused);
    // Past its two minutes it is refused.
    await expect(
      consumeOrderActionApproval(w.prisma, req, at(1000 + APPROVAL_TTL_MS + 1)),
    ).rejects.toMatchObject(refused);
    // In time, once.
    await expect(
      consumeOrderActionApproval(w.prisma, req, at(2000)),
    ).resolves.toMatchObject({ approverUserId: 'u-owner' });
    await expect(
      consumeOrderActionApproval(w.prisma, req, at(3000)),
    ).rejects.toMatchObject(refused);
    const granted = w.audit.find(
      (a) => a.action === 'manager_approval.granted',
    );
    expect(granted?.details).toMatchObject({
      remote: true,
      action: 'void_after_kot',
      itemId: 'line-naan',
      quantity: 1,
      orderId: 'o-open',
    });
    expect(granted?.details).not.toHaveProperty('discountType');
  });

  it('a cancel_order token cancels that order only and names no line', async () => {
    const w = world();
    const grant = await claimed(w, {
      action: 'cancel_order',
      orderId: 'o-open',
    });
    expect(w.approvals[0]).toMatchObject({
      action: 'cancel_order',
      itemId: null,
      approvedQuantity: null,
    });
    const req = {
      businessId: 'r-1',
      token: grant.approvalToken,
      requestedByUserId: 'u-staff',
      action: 'cancel_order' as const,
      orderId: 'o-open',
    };
    const refused = { response: { code: 'MANAGER_APPROVAL_EXPIRED' } };
    await expect(
      consumeOrderActionApproval(
        w.prisma,
        { ...req, orderId: 'o-elsewhere' },
        at(2000),
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      consumeOrderActionApproval(
        w.prisma,
        { ...req, action: 'void_after_kot', itemId: 'line-naan' },
        at(2000),
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      consumeOrderActionApproval(w.prisma, req, at(2000)),
    ).resolves.toBeTruthy();
  });
});
