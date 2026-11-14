/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built async mocks are untyped */
// Small in-memory tables for the remote approval specs (BE-NAT-01, CQ-11).
// Not a spec itself: the specs that import it mock PrismaService,
// AuditLogService and Better Auth before importing it.
import {
  RemoteApprovalService,
  type ReauthEvidence,
  type RemoteApprover,
} from './remote-approval.service';

export type Row = Record<string, any>;

export const T0 = new Date('2026-10-14T08:00:00Z');
export const at = (ms: number) => new Date(T0.getTime() + ms);

/** One `where` value: `{ gt }`, `{ in }`, null (absent too) or an exact value. */
function matchesValue(actual: unknown, v: unknown): boolean {
  if (v === null) return (actual ?? null) === null;
  if (typeof v !== 'object') return actual === v;
  if (v instanceof Date) return actual === v;
  if ('gt' in v) return (actual as number) > (v as { gt: number }).gt;
  if ('in' in v) return (v as { in: unknown[] }).in.includes(actual);
  return false;
}

export function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => matchesValue(row[k], v));
}

const findIn =
  (rows: Row[]) =>
  async ({ where }: any) =>
    rows.find((r) => matches(r, where)) ?? null;

const updateIn =
  (rows: Row[]) =>
  async ({ where, data }: any) => {
    const hit = rows.filter((r) => matches(r, where));
    for (const r of hit) Object.assign(r, data);
    return { count: hit.length };
  };

function orderRows(): Row[] {
  const order = (
    id: string,
    businessId: string,
    status: string,
    subtotal: number,
  ) => ({
    id,
    businessId,
    status,
    deletedAt: null,
    pricing: { subtotal },
  });
  return [
    {
      ...order('o-open', 'r-1', 'active', 1180),
      items: [
        { id: 'line-naan', name: 'Butter Naan', quantity: 4 },
        { id: 'line-chai', name: 'Chai', quantity: 1 },
      ],
    },
    order('o-paid', 'r-1', 'completed', 500),
    order('o-other', 'r-2', 'active', 900),
  ];
}

const memberRows = (): Row[] => [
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

function requestTable(requests: Row[], nextId: () => string) {
  return {
    create: jest.fn(async ({ data }: any) => {
      const row = {
        id: `mar-${nextId()}`,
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
    findFirst: jest.fn(findIn(requests)),
    findMany: jest.fn(async ({ where }: any) =>
      requests.filter((r) => matches(r, where)),
    ),
    updateMany: jest.fn(updateIn(requests)),
  };
}

function approvalTable(approvals: Row[], nextId: () => string) {
  return {
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `ma-${nextId()}`, usedAt: null, ...data };
      approvals.push(row);
      return row;
    }),
    findUnique: jest.fn(
      async ({ where }: any) =>
        approvals.find((a) => a.tokenHash === where.tokenHash) ?? null,
    ),
    updateMany: jest.fn(updateIn(approvals)),
  };
}

function orderTable(orders: Row[]) {
  return {
    findFirst: jest.fn(findIn(orders)),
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
  };
}

function userTable() {
  const users = new Map([
    ['u-staff', 'Sam'],
    ['u-owner', 'Olivia'],
    ['u-mgr', 'Meera'],
  ]);
  return {
    findUnique: jest.fn(async ({ where }: any) =>
      users.has(where.id) ? { name: users.get(where.id) } : null,
    ),
    findMany: jest.fn(async ({ where }: any) =>
      (where.id.in as string[]).map((id) => ({ id, name: users.get(id) })),
    ),
  };
}

/** The password brake counts this user's REAUTH_FAILED refusals. */
function auditCountTable(audit: Row[]) {
  return {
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
}

function recorders(audit: Row[], emitted: { event: string; payload: any }[]) {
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
  return { auditLog, events };
}

class TestService extends RemoteApprovalService {
  password = 'correct horse';
  protected async verifyPassword(_userId: string, password: string) {
    return password === this.password;
  }
}

export function world() {
  const requests: Row[] = [];
  const approvals: Row[] = [];
  const audit: Row[] = [];
  const emitted: { event: string; payload: any }[] = [];
  const members = memberRows();
  let seq = 0;
  const nextId = () => String(++seq);
  const prisma: any = {
    managerApprovalRequest: requestTable(requests, nextId),
    managerApproval: approvalTable(approvals, nextId),
    order: orderTable(orderRows()),
    user: userTable(),
    businessUser: { findFirst: jest.fn(findIn(members)) },
    auditLog: auditCountTable(audit),
    $executeRaw: jest.fn(async () => 0),
  };
  prisma.$transaction = jest.fn(async (fn: (tx: any) => any) => fn(prisma));
  const { auditLog, events } = recorders(audit, emitted);
  const svc = new TestService(prisma, auditLog, events, {} as any);
  return { svc, prisma, requests, approvals, audit, emitted, members };
}

export type World = ReturnType<typeof world>;

export const OWNER: RemoteApprover = {
  userId: 'u-owner',
  role: 'restaurant_owner',
  memberId: 'bu-owner',
};
export const MGR: RemoteApprover = {
  userId: 'u-mgr',
  role: 'manager',
  memberId: 'bu-mgr',
};

/** A browser session signed in an hour ago: only the password works. */
export const OLD_SESSION: ReauthEvidence = {
  session: { createdAt: at(-3_600_000), deviceId: null },
  device: null,
};
/** The owner's own phone, signed in a week ago, session bound to it. */
export const OWNER_PHONE: ReauthEvidence = {
  session: { createdAt: at(-7 * 86_400_000), deviceId: 'dev-owner' },
  device: {
    id: 'dev-owner',
    businessId: null,
    userId: 'u-owner',
    kind: 'personal',
    mode: null,
  },
};

export const DISCOUNT = { type: 'percentage' as const, value: 15 };

export async function pending(w: World, over: Row = {}) {
  return w.svc.create(
    'r-1',
    'u-staff',
    // A new sale sends the till's quoted subtotal (₹40 here).
    { discount: DISCOUNT, subtotal: 40, ...over },
    undefined,
    T0,
  );
}
