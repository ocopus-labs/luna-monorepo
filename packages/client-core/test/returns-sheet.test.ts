import { describe, expect, it, vi } from 'vitest';
import { createStaffClient, fetchReturn, fetchReturns, quoteReturn, returnsKeys } from '../src';

/** The return sheet's reads: the server's preview, the list filters, one return. */
describe('returns: quote, list and detail', () => {
  function client(reply: (req: Request) => unknown) {
    const seen: Array<{ line: string; body: unknown }> = [];
    const fetch = vi.fn(async (req: Request) => {
      const u = new URL(req.url);
      seen.push({
        line: `${req.method} ${u.pathname}${u.search}`,
        body: req.method === 'POST' ? await req.clone().json() : null,
      });
      return new Response(JSON.stringify(reply(req)), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    return { c: createStaffClient({ baseUrl: 'https://api.test', fetch }), seen };
  }

  it('asks the server to value the lines and sends no amount or restock', async () => {
    const { c, seen } = client(() => ({
      orderId: 'o-1',
      currency: 'INR',
      lines: [],
      taxableValue: 900,
      taxValue: 45,
      totalValue: 945,
    }));
    const q = await quoteReturn(c, 'b-1', {
      orderId: 'o-1',
      lines: [{ orderLineId: 'l-1', qty: 1, restock: true }],
    });
    expect(q.totalValue).toBe(945);
    expect(seen[0]).toEqual({
      line: 'POST /api/v1/business/b-1/returns/quote',
      body: { orderId: 'o-1', lines: [{ orderLineId: 'l-1', qty: 1 }] },
    });
  });

  it('filters the list by settlement and reads one return', async () => {
    const { c, seen } = client((req) =>
      new URL(req.url).pathname.endsWith('/returns') ? { returns: [] } : { id: 'r-1' },
    );
    await fetchReturns(c, 'b-1', undefined, { settlement: 'exchange_credit', limit: 100 });
    await fetchReturn(c, 'b-1', 'r-1');
    expect(seen.map((s) => s.line)).toEqual([
      'GET /api/v1/business/b-1/returns?settlement=exchange_credit&limit=100',
      'GET /api/v1/business/b-1/returns/r-1',
    ]);
    expect(returnsKeys.list('b-1', undefined, 'mixed')).toEqual([
      'biz',
      'b-1',
      'returns',
      'list',
      null,
      'mixed',
    ]);
  });
});
