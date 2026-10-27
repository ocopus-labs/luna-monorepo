import { describe, expect, it, vi } from 'vitest';
import { createStaffClient, instantSale, onAccountMinor, type InstantSaleBody } from '../src';

// QA-F1 (RCP-3): the instant sale's order comes back without its payments;
// the sale's own tender rows fill them in, so the till can tell an
// on-account sale ("On account", not "Paid").
describe('instantSale result (QA-F1 RCP-3)', () => {
  const reply = (orderPayments?: unknown[]) =>
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            order: {
              id: 'o1',
              orderNumber: 'ORD-1',
              currency: 'INR',
              status: 'completed',
              paymentStatus: 'paid',
              dueDate: '2026-11-11T00:00:00.000Z',
              items: [],
              pricing: { subtotal: 3499, total: 3499, taxAmount: 0 },
              ...(orderPayments && { payments: orderPayments }),
            },
            sale: {
              payments: [
                {
                  id: 'p1',
                  paymentNumber: 'PAY-1',
                  method: 'on_account',
                  amount: 3499,
                  status: 'completed',
                },
              ],
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    ) as unknown as typeof globalThis.fetch;

  const body = {
    items: [],
    orderType: 'counter',
    idempotencyKey: 'k',
    settle: { payments: [] },
  } as unknown as InstantSaleBody;

  it('takes the sale’s tender rows when the order has none', async () => {
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch: reply() });
    const { order } = await instantSale(client, 'b1', body);
    expect(order.payments.map((p) => p.method)).toEqual(['on_account']);
    expect(onAccountMinor(order)).toBe(349900n);
    expect(order.dueDate).toBe('2026-11-11');
  });

  it('keeps the order’s own payments when it has them', async () => {
    const client = createStaffClient({
      baseUrl: 'https://api.test',
      fetch: reply([{ id: 'p9', method: 'cash', amount: 3499, status: 'completed' }]),
    });
    const { order } = await instantSale(client, 'b1', body);
    expect(order.payments.map((p) => p.method)).toEqual(['cash']);
    expect(onAccountMinor(order)).toBe(0n);
  });
});
