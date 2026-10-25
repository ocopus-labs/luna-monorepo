import { describe, expect, it, vi } from 'vitest';
import {
  createStaffClient,
  fetchReturnCredit,
  recordReturnCreditPayment,
  returnBody,
  returnCreditPaymentBody,
  returnCreditTender,
  returnsKeys,
} from '../src';

/** ORD-5: exchanges and return credit, the client calls. */

describe('return credit (ORD-5)', () => {
  it('an exchange return is a return with refundMethod exchange_credit, never an amount', () => {
    const body = returnBody({
      orderId: 'o-1',
      lines: [{ orderLineId: 'l-1', qty: 1, restock: true }],
      refundMethod: 'exchange_credit',
      idempotencyKey: 'k-0000001',
    });
    expect(body).toEqual({
      orderId: 'o-1',
      lines: [{ orderLineId: 'l-1', qty: 1, restock: true }],
      refundMethod: 'exchange_credit',
      idempotencyKey: 'k-0000001',
    });
    expect(body).not.toHaveProperty('amount');
  });

  it('builds the return_credit tender and payment bodies', () => {
    expect(returnCreditTender(' cr-1 ', 1050)).toEqual({
      method: 'return_credit',
      amount: 1050,
      returnCreditId: 'cr-1',
    });
    expect(
      returnCreditPaymentBody({ orderId: 'o-2', creditId: 'cr-1', amount: 525, idempotencyKey: 'k' }),
    ).toEqual({
      orderId: 'o-2',
      method: 'return_credit',
      amount: 525,
      returnCreditId: 'cr-1',
      idempotencyKey: 'k',
    });
    expect(returnsKeys.credit('b', 'cr-1')).toEqual(['biz', 'b', 'returns', 'credit', 'cr-1']);
  });

  it('reads a credit and pays with it on the business routes', async () => {
    const seen: string[] = [];
    const fetch = vi.fn(async (req: Request) => {
      seen.push(`${req.method} ${new URL(req.url).pathname}`);
      const body =
        req.method === 'GET'
          ? {
              creditId: 'cr-1',
              orderId: 'o-1',
              currency: 'INR',
              creditAmount: 1050,
              creditBalance: 525,
              expiresAt: null,
              usable: true,
              redemptions: [],
            }
          : { payment: { id: 'p-1' }, orderPaymentStatus: 'paid', remainingBalance: 0 };
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const credit = await fetchReturnCredit(client, 'b-1', 'cr-1');
    expect(credit.creditBalance).toBe(525);
    await recordReturnCreditPayment(client, 'b-1', {
      orderId: 'o-2',
      creditId: 'cr-1',
      amount: 525,
      idempotencyKey: 'k-1',
    });
    expect(seen).toEqual([
      'GET /api/v1/business/b-1/returns/credits/cr-1',
      'POST /api/v1/business/b-1/payments',
    ]);
  });
});
