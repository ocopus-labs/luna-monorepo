import { describe, expect, it, vi } from 'vitest';
import { createCustomerClient, payableAfterPlace } from '../src';

/** CH-1b: the guest checkout starts a payment for the balance due, not the placed total. */

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function client(body: unknown) {
  const fetchFn = vi.fn(async (_req: Request) => json(body));
  return {
    c: createCustomerClient({
      baseUrl: 'http://api.test',
      fetch: fetchFn as unknown as typeof fetch,
    }),
    fetchFn,
  };
}

const tracked = (balanceDue: number) => ({
  order: {
    id: 'o-1',
    orderNumber: 'ORD-1',
    status: 'confirmed',
    paymentStatus: balanceDue > 0 ? 'partial' : 'paid',
    balanceDue,
    pricing: { subtotal: 250.5, total: 250.5 },
    items: [],
  },
});

describe('payableAfterPlace', () => {
  it('a freshly placed order pays its total, with no extra request', async () => {
    const { c, fetchFn } = client(tracked(0));
    await expect(
      payableAfterPlace(c, { trackingToken: 'tok-1', total: 250.5, replay: false }),
    ).resolves.toBe(250.5);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('a replayed checkout pays the balance the tracker reports (partly paid since)', async () => {
    const { c, fetchFn } = client(tracked(100.25));
    await expect(
      payableAfterPlace(c, { trackingToken: 'tok-1', total: 250.5, replay: true }),
    ).resolves.toBe(100.25);
    expect(new URL((fetchFn.mock.calls[0][0] as Request).url).pathname).toBe(
      '/api/v1/public/order/track/tok-1',
    );
  });
});
