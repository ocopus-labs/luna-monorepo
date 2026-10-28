import { describe, expect, it } from 'vitest';
import { createStaffClient } from '../src';
import {
  alterationKeys,
  cancelAlteration,
  collectAlteration,
  createAlteration,
  fetchAlteration,
  fetchAlterations,
  moveAlteration,
  updateAlteration,
} from '../src/orders/alterations';
import { parsePosOrder } from '../src/pos/model';
import { readClassOf } from '../src/query/classes';

describe('RX-49 alteration tickets', () => {
  it('ticket reads are class C (measurements never kept on a device)', () => {
    expect(readClassOf(alterationKeys.list('b1', { due: 'today' }))).toBe('C');
    expect(readClassOf(alterationKeys.ticket('b1', 't1'))).toBe('C');
  });

  it('a till order line keeps its id and catalog item (the ticket names them)', () => {
    const order = parsePosOrder({
      id: 'o1',
      currency: 'INR',
      items: [
        { id: 'l1', menuItemId: 'm-jacket', name: 'Jacket', quantity: 1, totalPrice: 2625 },
        { name: 'Legacy line', quantity: 1, totalPrice: 10 },
      ],
      pricing: {},
      payments: [],
    });
    expect(order.lines[0]).toMatchObject({ id: 'l1', menuItemId: 'm-jacket' });
    expect(order.lines[1]!.id).toBeUndefined();
  });
});

function recordingClient(body: unknown) {
  const seen: Array<{ path: string; method: string; body: unknown }> = [];
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: (async (req: Request) => {
      const text = await req.text();
      const url = new URL(req.url);
      seen.push({
        path: url.pathname + url.search,
        method: req.method,
        body: text ? JSON.parse(text) : null,
      });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  });
  return { client, seen };
}

describe('RX-49 alteration ticket requests', () => {
  const ticket = { id: 't1', ticketNumber: 'ALT-0001' };
  const base = '/api/v1/business/b1/alterations';

  it('reads the board with only the filters given', async () => {
    const { client, seen } = recordingClient({ tickets: [] });
    await fetchAlterations(client, 'b1');
    await fetchAlterations(client, 'b1', { status: 'ready', due: 'today', tailor: 'none' });
    expect(seen.map((s) => [s.method, s.path])).toEqual([
      ['GET', base],
      ['GET', `${base}?status=ready&due=today&tailor=none`],
    ]);
  });

  it('each ticket call hits its path and returns the ticket', async () => {
    const { client, seen } = recordingClient({ ticket });
    expect(await fetchAlteration(client, 'b1', 't1')).toEqual(ticket);
    expect(await createAlteration(client, 'b1', { orderId: 'o1' } as never)).toEqual(ticket);
    expect(await updateAlteration(client, 'b1', 't1', { notes: 'x' } as never)).toEqual(ticket);
    expect(await moveAlteration(client, 'b1', 't1', 'ready')).toEqual(ticket);
    expect(await collectAlteration(client, 'b1', 't1')).toEqual(ticket);
    expect(await collectAlteration(client, 'b1', 't1', { waiveCharge: true })).toEqual(ticket);
    expect(seen).toEqual([
      { method: 'GET', path: `${base}/t1`, body: null },
      { method: 'POST', path: base, body: { orderId: 'o1' } },
      { method: 'PATCH', path: `${base}/t1`, body: { notes: 'x' } },
      { method: 'POST', path: `${base}/t1/move`, body: { to: 'ready' } },
      { method: 'POST', path: `${base}/t1/collect`, body: {} },
      { method: 'POST', path: `${base}/t1/collect`, body: { waiveCharge: true } },
    ]);
  });

  it('cancel returns the whole response', async () => {
    const res = { ticket, chargeBillLeftOpen: true };
    const { client, seen } = recordingClient(res);
    expect(await cancelAlteration(client, 'b1', 't1', 'changed mind')).toEqual(res);
    expect(seen).toEqual([
      { method: 'POST', path: `${base}/t1/cancel`, body: { reason: 'changed mind' } },
    ]);
  });
});
