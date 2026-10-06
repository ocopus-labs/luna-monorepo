// Manager PIN approval (BE-POS-03) on small in-memory tables.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));

import { ForbiddenException } from '@nestjs/common';
import {
  ManagerApprovalService,
  PIN_MAX_ATTEMPTS,
} from './manager-approval.service';
import {
  consumeManagerApproval,
  findUsableManagerApproval,
  hashApprovalToken,
  hashPin,
  verifyPin,
} from './manager-approval.tokens';

type Row = Record<string, any>;

function world() {
  const members: Row[] = [
    {
      id: 'bu-mgr',
      restaurantId: 'r-1',
      userId: 'u-mgr',
      role: 'manager',
      status: 'active',
      user: { name: 'Meera' },
    },
    {
      id: 'bu-staff',
      restaurantId: 'r-1',
      userId: 'u-staff',
      role: 'staff',
      status: 'active',
      user: { name: 'Sam' },
    },
    {
      id: 'bu-other',
      restaurantId: 'r-2',
      userId: 'u-x',
      role: 'manager',
      status: 'active',
      user: { name: 'X' },
    },
  ];
  const pins: Row[] = [];
  const approvals: Row[] = [];
  const audit: Row[] = [];
  const memberOf = (id: string) => members.find((m) => m.id === id)!;
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'gt' in v) return row[k] > v.gt;
      return row[k] === v;
    });
  const prisma: any = {
    businessUser: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(members.find((m) => matches(m, where)) ?? null),
      ),
    },
    order: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          where.restaurantId === 'r-1' && where.id === 'o-1'
            ? { id: 'o-1' }
            : null,
        ),
      ),
    },
    managerPin: {
      findUnique: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          pins.find((p) => p.businessUserId === where.businessUserId) ?? null,
        ),
      ),
      findFirst: jest.fn(({ where }: { where: Row }) => {
        const p = pins.find((x) => matches(x, where));
        return Promise.resolve(
          p ? { ...p, businessUser: memberOf(p.businessUserId) } : null,
        );
      }),
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          pins
            .filter((p) => p.restaurantId === where.restaurantId)
            .map((p) => ({
              lockedUntil: p.lockedUntil,
              businessUser: memberOf(p.businessUserId),
            })),
        ),
      ),
      upsert: jest.fn(({ where, create, update }: Row) => {
        const found = pins.find(
          (p) => p.businessUserId === where.businessUserId,
        );
        if (found) Object.assign(found, update, { updatedAt: new Date() });
        else
          pins.push({
            id: `pin-${pins.length + 1}`,
            failedAttempts: 0,
            lockedUntil: null,
            ...create,
            updatedAt: new Date(),
          });
        return Promise.resolve(found ?? pins[pins.length - 1]);
      }),
      update: jest.fn(({ where, data }: Row) => {
        const p = pins.find(
          (x) => x.id === where.id && x.restaurantId === where.restaurantId,
        )!;
        if (data.failedAttempts?.increment)
          p.failedAttempts += data.failedAttempts.increment;
        return Promise.resolve({ failedAttempts: p.failedAttempts });
      }),
      updateMany: jest.fn(({ where, data }: Row) => {
        const rows = pins.filter((p) => matches(p, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
      deleteMany: jest.fn(({ where }: Row) => {
        const i = pins.findIndex((p) => matches(p, where));
        if (i < 0) return Promise.resolve({ count: 0 });
        pins.splice(i, 1);
        return Promise.resolve({ count: 1 });
      }),
    },
    managerApproval: {
      create: jest.fn(({ data }: Row) => {
        const row = {
          id: `ap-${approvals.length + 1}`,
          usedAt: null,
          usedOnOrderId: null,
          ...data,
        };
        approvals.push(row);
        return Promise.resolve(row);
      }),
      findUnique: jest.fn(({ where }: Row) =>
        Promise.resolve(
          approvals.find((a) => a.tokenHash === where.tokenHash) ?? null,
        ),
      ),
      updateMany: jest.fn(({ where, data }: Row) => {
        const rows = approvals.filter(
          (a) =>
            a.id === where.id &&
            a.restaurantId === where.restaurantId &&
            a.usedAt === null &&
            a.expiresAt > where.expiresAt.gt,
        );
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
  };
  const auditLog = {
    create: jest.fn((...args: unknown[]) => {
      audit.push({ action: args[2], userId: args[1], details: args[5] });
      return Promise.resolve();
    }),
  };
  const service = new ManagerApprovalService(prisma, auditLog as never);
  return { service, prisma, pins, approvals, audit };
}

const DISCOUNT = { type: 'percentage' as const, value: 30 };

async function withPin() {
  const w = world();
  await w.service.setOwnPin('r-1', 'u-mgr', { pin: '4321' });
  return w;
}

describe('PIN hashing', () => {
  it('stores a salted scrypt hash, never the PIN', async () => {
    const a = await hashPin('1234');
    const b = await hashPin('1234');
    expect(a).toMatch(/^scrypt:/);
    expect(a).not.toContain('1234');
    expect(a).not.toBe(b);
    expect(await verifyPin('1234', a)).toBe(true);
    expect(await verifyPin('1235', a)).toBe(false);
  });
});

describe('ManagerApprovalService — PINs', () => {
  it('a manager sets their PIN; it is hashed and audited', async () => {
    const { pins, audit } = await withPin();
    expect(pins).toHaveLength(1);
    expect(pins[0].pinHash).not.toContain('4321');
    expect(audit.map((a) => a.action)).toEqual(['manager_pin.set']);
  });

  it('staff cannot hold a PIN', async () => {
    const { service } = world();
    await expect(
      service.setOwnPin('r-1', 'u-staff', { pin: '1111' }),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_PIN_NOT_ALLOWED' },
    });
  });

  it('changing a PIN needs the current one', async () => {
    const { service, pins } = await withPin();
    const before = pins[0].pinHash;
    await expect(
      service.setOwnPin('r-1', 'u-mgr', { pin: '9999' }),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_PIN_INVALID' },
    });
    expect(pins[0].pinHash).toBe(before);
    await service.setOwnPin('r-1', 'u-mgr', {
      pin: '9999',
      currentPin: '4321',
    });
    expect(await verifyPin('9999', pins[0].pinHash)).toBe(true);
  });

  it('an owner reset removes the PIN, scoped to the business', async () => {
    const { service, pins } = await withPin();
    await expect(service.resetPin('r-2', 'u-owner', 'bu-mgr')).rejects.toThrow(
      'no PIN',
    );
    await service.resetPin('r-1', 'u-owner', 'bu-mgr');
    expect(pins).toHaveLength(0);
  });

  it('lists approvers without any hash', async () => {
    const { service } = await withPin();
    const list = await service.listApprovers('r-1');
    expect(list).toEqual([
      { memberId: 'bu-mgr', name: 'Meera', role: 'manager', locked: false },
    ]);
  });
});

describe('ManagerApprovalService — approve', () => {
  it('a correct PIN issues a single-use token bound to the cashier and discount', async () => {
    const { service, approvals, audit } = await withPin();
    const res = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '4321',
      discount: DISCOUNT,
    });
    expect(res.approver).toEqual({ memberId: 'bu-mgr', name: 'Meera' });
    expect(approvals[0]).toMatchObject({
      restaurantId: 'r-1',
      approverUserId: 'u-mgr',
      requestedByUserId: 'u-staff',
      discountType: 'percentage',
      discountValue: 30,
      tokenHash: hashApprovalToken(res.approvalToken),
    });
    expect(approvals[0]).not.toHaveProperty('token');
    expect(audit.at(-1)).toMatchObject({
      action: 'manager_approval.granted',
      userId: 'u-mgr',
    });
  });

  it('a wrong PIN is refused and counted; the fifth locks it', async () => {
    const { service, pins, audit } = await withPin();
    for (let i = 1; i < PIN_MAX_ATTEMPTS; i++) {
      await expect(
        service.approve('r-1', 'u-staff', {
          approverMemberId: 'bu-mgr',
          pin: '0000',
          discount: DISCOUNT,
        }),
      ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_INVALID' } });
    }
    expect(pins[0].failedAttempts).toBe(PIN_MAX_ATTEMPTS - 1);
    await expect(
      service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '0000',
        discount: DISCOUNT,
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_INVALID' } });
    expect(pins[0].lockedUntil).toBeInstanceOf(Date);
    expect(audit.at(-1)?.action).toBe('manager_pin.locked');

    // Even the right PIN is refused while locked.
    await expect(
      service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '4321',
        discount: DISCOUNT,
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_LOCKED' } });
  });

  it('a member of another business, or one without a PIN, gets the wrong-PIN answer', async () => {
    const { service } = await withPin();
    for (const approverMemberId of ['bu-other', 'bu-staff', 'nobody']) {
      const err = await service
        .approve('r-1', 'u-staff', {
          approverMemberId,
          pin: '4321',
          discount: DISCOUNT,
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: 'MANAGER_PIN_INVALID',
      });
    }
  });
});

describe('approval tokens', () => {
  async function issued() {
    const w = await withPin();
    const res = await w.service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '4321',
      discount: DISCOUNT,
    });
    return { ...w, token: res.approvalToken };
  }
  const req = (token: string, over: Record<string, unknown> = {}) => ({
    restaurantId: 'r-1',
    token,
    requestedByUserId: 'u-staff',
    discount: DISCOUNT,
    orderId: 'o-1',
    ...over,
  });

  it('is used once', async () => {
    const { prisma, token, approvals } = await issued();
    await consumeManagerApproval(prisma, req(token));
    expect(approvals[0]).toMatchObject({ usedOnOrderId: 'o-1' });
    await expect(
      consumeManagerApproval(prisma, req(token)),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });

  it.each([
    ['another cashier', { requestedByUserId: 'u-other' }],
    ['another business', { restaurantId: 'r-2' }],
    ['a bigger discount', { discount: { type: 'percentage', value: 50 } }],
    ['a fixed discount', { discount: { type: 'fixed', value: 30 } }],
  ])('is refused for %s', async (_label, over) => {
    const { prisma, token } = await issued();
    await expect(
      findUsableManagerApproval(prisma, req(token, over) as never),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });

  it('expires', async () => {
    const { prisma, token } = await issued();
    const later = new Date(Date.now() + 3 * 60 * 1000);
    await expect(
      findUsableManagerApproval(prisma, req(token), later),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });
});
