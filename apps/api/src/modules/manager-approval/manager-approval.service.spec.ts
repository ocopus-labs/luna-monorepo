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
      businessId: 'r-1',
      userId: 'u-mgr',
      role: 'manager',
      status: 'active',
      user: { name: 'Meera' },
    },
    {
      id: 'bu-staff',
      businessId: 'r-1',
      userId: 'u-staff',
      role: 'staff',
      status: 'active',
      user: { name: 'Sam' },
    },
    {
      id: 'bu-other',
      businessId: 'r-2',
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
    business: {
      findUnique: jest.fn().mockResolvedValue({ franchiseId: null }),
    },
    franchise: { findUnique: jest.fn().mockResolvedValue(null) },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(members.find((m) => matches(m, where)) ?? null),
      ),
    },
    order: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          where.businessId === 'r-1' && where.id === 'o-1'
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
            .filter((p) => p.businessId === where.businessId)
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
          (x) => x.id === where.id && x.businessId === where.businessId,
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
            a.businessId === where.businessId &&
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
      audit.push({
        action: args[2],
        userId: args[1],
        entity: args[3],
        entityId: args[4],
        details: args[5],
      });
      return Promise.resolve();
    }),
  };
  const service = new ManagerApprovalService(prisma, auditLog as never);
  return { service, prisma, pins, approvals, audit };
}

const DISCOUNT = { type: 'percentage' as const, value: 30 };

async function withPin() {
  const w = world();
  await w.service.setOwnPin('r-1', 'u-mgr', { pin: '2580' });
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
    expect(pins[0].pinHash).not.toContain('2580');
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
      service.setOwnPin('r-1', 'u-mgr', { pin: '1357' }),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_PIN_INVALID' },
    });
    expect(pins[0].pinHash).toBe(before);
    await service.setOwnPin('r-1', 'u-mgr', {
      pin: '1357',
      currentPin: '2580',
    });
    expect(await verifyPin('1357', pins[0].pinHash)).toBe(true);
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

describe('ManagerApprovalService — PIN rules (BE-TEAM-28)', () => {
  it('refuses a weak PIN with MANAGER_PIN_WEAK', async () => {
    const { service, pins } = world();
    for (const pin of ['1111', '1234', '4321', '000000']) {
      await expect(
        service.setOwnPin('r-1', 'u-mgr', { pin }),
      ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_WEAK' } });
    }
    expect(pins).toHaveLength(0);
  });

  it('a new PIN is 4 to 6 digits; verifying still accepts older 8-digit PINs', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { SetManagerPinDto, RequestManagerApprovalDto } =
      await import('./dto');
    const errs = async (cls: any, body: object) =>
      (await validate(plainToInstance(cls, body))).map((e) => e.property);
    expect(await errs(SetManagerPinDto, { pin: '2580913' })).toContain('pin');
    expect(await errs(SetManagerPinDto, { pin: '258091' })).toEqual([]);
    expect(
      await errs(RequestManagerApprovalDto, {
        approverMemberId: 'bu-mgr',
        pin: '25809137',
        discount: { type: 'percentage', value: 5 },
      }),
    ).not.toContain('pin');
  });

  it('reads the caller’s own PIN state without the hash', async () => {
    const { service } = await withPin();
    const status = await service.getOwnStatus('r-1', 'u-mgr');
    expect(status).toMatchObject({ set: true, locked: false, allowed: true });
    expect(status.setAt).toBeInstanceOf(Date);
    expect(JSON.stringify(status)).not.toContain('scrypt');
    await expect(service.getOwnStatus('r-1', 'u-staff')).resolves.toMatchObject(
      {
        set: false,
        allowed: false,
      },
    );
  });

  it('an owner cannot reset a more senior franchise owner’s PIN', async () => {
    const w = world();
    w.prisma.business.findUnique.mockResolvedValue({ franchiseId: 'f-1' });
    w.prisma.franchise.findUnique.mockResolvedValue({ status: 'active' });
    w.prisma.franchiseUser.findFirst.mockImplementation(
      ({ where }: { where: Row }) =>
        Promise.resolve(
          where.userId === 'u-mgr'
            ? { role: 'franchise_owner', permissions: [] }
            : null,
        ),
    );
    await w.service.setOwnPin('r-1', 'u-mgr', { pin: '2580' });
    await expect(
      w.service.resetPin(
        'r-1',
        'u-owner',
        'bu-mgr',
        undefined,
        'restaurant_owner',
      ),
    ).rejects.toMatchObject({ response: { code: 'TEAM_TARGET_SENIOR' } });
    expect(w.pins).toHaveLength(1);
  });
});

describe('ManagerApprovalService — approve', () => {
  it('a correct PIN issues a single-use token bound to the cashier and discount', async () => {
    const { service, approvals, audit } = await withPin();
    const res = await service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      discount: DISCOUNT,
    });
    expect(res.approver).toEqual({ memberId: 'bu-mgr', name: 'Meera' });
    expect(approvals[0]).toMatchObject({
      businessId: 'r-1',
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
        pin: '2580',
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
          pin: '2580',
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

describe('ManagerApprovalService — kiosk exit (NAT-06)', () => {
  const KITCHEN = { id: 'dev-1', businessId: 'r-1', kind: 'shared' };

  it('a correct PIN approves, records the device and issues nothing', async () => {
    const { service, approvals, audit } = await withPin();
    const res = await service.approveKioskExit(
      'r-1',
      'u-staff',
      { approverMemberId: 'bu-mgr', pin: '2580' },
      KITCHEN,
    );
    expect(res.approver).toEqual({ memberId: 'bu-mgr', name: 'Meera' });
    expect(res).not.toHaveProperty('approvalToken');
    expect(approvals).toHaveLength(0);
    expect(audit.at(-1)).toMatchObject({
      action: 'device.kiosk_exit_approved',
      userId: 'u-mgr',
      details: { requestedBy: 'u-staff', approverMemberId: 'bu-mgr' },
    });
  });

  it('records the device only when it is this business’s shared device', async () => {
    const { service, prisma, audit } = await withPin();
    await service.approveKioskExit(
      'r-1',
      'u-staff',
      { approverMemberId: 'bu-mgr', pin: '2580' },
      KITCHEN,
    );
    expect(audit.at(-1)).toMatchObject({ entity: 'device', entityId: 'dev-1' });
    for (const device of [
      { id: 'dev-2', businessId: 'r-2', kind: 'shared' },
      { id: 'dev-3', businessId: null, kind: 'personal' },
      null,
    ]) {
      await service.approveKioskExit(
        'r-1',
        'u-staff',
        { approverMemberId: 'bu-mgr', pin: '2580' },
        device,
      );
      expect(audit.at(-1)).toMatchObject({
        entity: 'business_user',
        entityId: 'bu-mgr',
      });
    }
    expect(prisma.managerPin.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessUserId: 'bu-mgr', businessId: 'r-1' },
      }),
    );
  });

  it('wrong PINs are refused and share the discount lockout', async () => {
    const { service, pins, audit } = await withPin();
    for (let i = 0; i < PIN_MAX_ATTEMPTS; i++) {
      await expect(
        service.approveKioskExit(
          'r-1',
          'u-staff',
          { approverMemberId: 'bu-mgr', pin: '1111' },
          KITCHEN,
        ),
      ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_INVALID' } });
    }
    expect(pins[0].lockedUntil).toBeInstanceOf(Date);
    expect(audit.at(-1)?.action).toBe('manager_pin.locked');
    expect(audit.some((a) => a.action === 'device.kiosk_exit_approved')).toBe(
      false,
    );
    await expect(
      service.approve('r-1', 'u-staff', {
        approverMemberId: 'bu-mgr',
        pin: '2580',
        discount: DISCOUNT,
      }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_LOCKED' } });
  });

  it('another business’s manager, staff or an unknown member gets the wrong-PIN answer', async () => {
    const { service } = await withPin();
    for (const approverMemberId of ['bu-other', 'bu-staff', 'nobody']) {
      await expect(
        service.approveKioskExit(
          'r-1',
          'u-staff',
          { approverMemberId, pin: '2580' },
          KITCHEN,
        ),
      ).rejects.toMatchObject({ response: { code: 'MANAGER_PIN_INVALID' } });
    }
  });
});

describe('approval tokens', () => {
  async function issued() {
    const w = await withPin();
    const res = await w.service.approve('r-1', 'u-staff', {
      approverMemberId: 'bu-mgr',
      pin: '2580',
      discount: DISCOUNT,
    });
    return { ...w, token: res.approvalToken };
  }
  const req = (token: string, over: Record<string, unknown> = {}) => ({
    businessId: 'r-1',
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
    ['another business', { businessId: 'r-2' }],
    ['a bigger discount', { discount: { type: 'percentage', value: 50 } }],
    ['a fixed discount', { discount: { type: 'fixed', value: 30 } }],
    // CH-6b: no staff user is no cashier (it used to be sent as '').
    ['no cashier (null)', { requestedByUserId: null }],
  ])('is refused for %s', async (_label, over) => {
    const { prisma, token } = await issued();
    await expect(
      findUsableManagerApproval(prisma, req(token, over) as never),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });

  it('CH-6b: a row stored with an empty requester never matches a null one', async () => {
    const { prisma, token, approvals } = await issued();
    approvals[0].requestedByUserId = '';
    await expect(
      consumeManagerApproval(prisma, req(token, { requestedByUserId: null })),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
    expect(approvals[0].usedAt ?? null).toBeNull();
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
