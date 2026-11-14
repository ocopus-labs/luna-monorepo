/* eslint-disable @typescript-eslint/no-unsafe-argument -- hand-built mocks are untyped */
// CQ-11: voids and cancels approved from a phone (BE-NAT-01), on small in-memory tables.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import { ConflictException } from '@nestjs/common';
import { APPROVAL_REQUESTED_EVENT } from 'src/lib/events/push.events';
import {
  APPROVAL_TTL_MS,
  consumeOrderActionApproval,
  findUsableManagerApproval,
} from './manager-approval.tokens';
import {
  OWNER,
  OWNER_PHONE,
  T0,
  at,
  world,
  type Row,
} from './remote-approval.spec-world';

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
