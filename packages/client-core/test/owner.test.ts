import { describe, expect, it, vi } from 'vitest';
import {
  approvalWords,
  approveRemoteRequest,
  claimRemoteApproval,
  clockLeft,
  createRemoteApproval,
  discountWords,
  ownerKeys,
  safeAlertPath,
  secondsUntil,
  tillNextStep,
} from '../src';

/** A fake openapi-fetch client that records calls and answers `data`. */
function fakeClient(data: unknown) {
  const calls: { method: string; path: string; init: unknown }[] = [];
  const answer = (method: string) => (path: string, init: unknown) => {
    calls.push({ method, path, init });
    return Promise.resolve({
      data,
      error: undefined,
      response: new Response(null, { status: 200 }),
    });
  };
  return {
    calls,
    client: { api: { GET: vi.fn(answer('GET')), POST: vi.fn(answer('POST')) } } as never,
  };
}

describe('Owner home keys', () => {
  it('live under the business, so they are released with it', () => {
    expect(ownerKeys.today('b1')).toEqual(['biz', 'b1', 'owner', 'today']);
    expect(ownerKeys.approvals('b1')[0]).toBe('biz');
    expect(ownerKeys.request('b1', 'r1')).toEqual(['biz', 'b1', 'approval-request', 'r1']);
  });
});

describe('remote approval (BE-NAT-01) client', () => {
  it('approve sends the re-auth method, and a password only when given', async () => {
    const { client, calls } = fakeClient({ id: 'r1', status: 'approved' });
    await approveRemoteRequest(client, 'b1', 'r1', { method: 'device' });
    await approveRemoteRequest(client, 'b1', 'r1', { method: 'password', password: 'pw' });
    expect(calls[0]!.path).toBe(
      '/api/v1/business/{businessId}/manager-approvals/{requestId}/approve',
    );
    expect(calls[0]!.init).toMatchObject({
      params: { path: { businessId: 'b1', requestId: 'r1' } },
      body: { reauth: { method: 'device' } },
    });
    expect((calls[0]!.init as { body: { reauth: object } }).body.reauth).not.toHaveProperty(
      'password',
    );
    expect(calls[1]!.init).toMatchObject({
      body: { reauth: { method: 'password', password: 'pw' } },
    });
  });

  it('the till sends only the discount (and order), never an amount it computed', async () => {
    const { client, calls } = fakeClient({
      id: 'r1',
      status: 'pending',
      expiresAt: '2026-10-14T08:03:00Z',
    });
    const r = await createRemoteApproval(client, 'b1', {
      discount: { type: 'percentage', value: 15 },
    });
    expect(r).toEqual({ id: 'r1', expiresAt: '2026-10-14T08:03:00Z' });
    expect((calls[0]!.init as { body: object }).body).toEqual({
      discount: { type: 'percentage', value: 15 },
    });
  });

  it('claim returns the PIN path’s Approval shape', async () => {
    const { client } = fakeClient({
      approvalToken: 'tok',
      expiresAt: '2026-10-14T08:05:00Z',
      approver: { memberId: 'bu-1', name: null },
    });
    await expect(claimRemoteApproval(client, 'b1', 'r1')).resolves.toEqual({
      token: 'tok',
      expiresAt: '2026-10-14T08:05:00Z',
      approverName: 'Manager',
    });
  });
});

describe('pure helpers', () => {
  it('counts down in whole seconds, never below zero', () => {
    const now = Date.parse('2026-10-14T08:00:00Z');
    expect(secondsUntil('2026-10-14T08:02:05Z', now)).toBe(125);
    expect(secondsUntil('2026-10-14T07:59:00Z', now)).toBe(0);
    expect(clockLeft(125)).toBe('2:05');
    expect(clockLeft(9)).toBe('0:09');
    expect(clockLeft(-3)).toBe('0:00');
  });

  it('maps a status to what the till does next', () => {
    expect(tillNextStep('pending')).toBe('wait');
    expect(tillNextStep('approved')).toBe('claim');
    expect(tillNextStep('approved', true)).toBe('done');
    expect(tillNextStep('claimed')).toBe('done');
    expect(tillNextStep('denied')).toBe('denied');
    expect(tillNextStep('expired')).toBe('expired');
    expect(tillNextStep('cancelled')).toBe('cancelled');
  });

  it('words a discount without arithmetic on money', () => {
    const money = (v: number) => `₹${v}`;
    expect(discountWords({ type: 'percentage', value: 15 }, money)).toBe('15% off');
    expect(discountWords({ type: 'fixed', value: 50 }, money)).toBe('₹50 off');
  });

  it('only follows alert paths of our own', () => {
    expect(safeAlertPath('/restaurant/x/owner?approval=1')).toBe('/restaurant/x/owner?approval=1');
    expect(safeAlertPath('//evil.example')).toBeNull();
    expect(safeAlertPath('https://evil.example')).toBeNull();
    expect(safeAlertPath(String.raw`/\evil.example`)).toBeNull();
    expect(safeAlertPath(null)).toBeNull();
  });
});

describe('CQ-11: order actions asked of a phone', () => {
  it('the till sends the action bound to its order, line and units, and nothing priced', async () => {
    const { client, calls } = fakeClient({
      id: 'r1',
      status: 'pending',
      expiresAt: '2026-10-14T08:03:00Z',
    });
    await createRemoteApproval(client, 'b1', {
      action: 'void_after_kot',
      orderId: 'o1',
      itemId: 'line-1',
      quantity: 1,
    });
    expect((calls[0]!.init as { body: object }).body).toEqual({
      action: 'void_after_kot',
      orderId: 'o1',
      itemId: 'line-1',
      quantity: 1,
    });
  });

  it('an approver reads the void or cancel, not a discount', () => {
    const money = (v: number) => `₹${v}`;
    const order = {
      id: 'o1',
      orderNumber: 'ORD-20261014-0042',
      subtotal: 500,
      currency: 'INR',
    };
    expect(
      approvalWords(
        {
          action: 'void_after_kot',
          discount: null,
          item: { id: 'l1', name: 'Butter Naan', quantity: 2, lineQuantity: 4 },
          order,
        },
        money,
      ),
    ).toBe('Void 2 of Butter Naan');
    expect(
      approvalWords(
        {
          action: 'void_after_kot',
          discount: null,
          item: { id: 'l1', name: null, quantity: null, lineQuantity: null },
          order,
        },
        money,
      ),
    ).toBe('Void a line');
    expect(
      approvalWords({ action: 'cancel_order', discount: null, item: null, order }, money),
    ).toBe('Cancel order 0042');
    expect(
      approvalWords(
        {
          action: 'discount',
          discount: { type: 'fixed', value: 50, amount: 50 },
          item: null,
          order: null,
        },
        money,
      ),
    ).toBe(discountWords({ type: 'fixed', value: 50 }, money));
  });
});
