import { describe, expect, it } from 'vitest';
import {
  createStaffClient,
  fetchHqPurchasing,
  fetchHqStockHealth,
  fetchHqTransfers,
  hqKeys,
  hqTransferDaysFrom,
  hqTransferStateFrom,
  readClassOf,
} from '../src';

/**
 * RX-43 HQ oversight client: the transfer list's query (state, window,
 * page) and the purchasing / stock-health reads; no outlet id is ever sent,
 * and HQ money is never persisted on the device (class C).
 */

function recordingClient(body: unknown) {
  const seen: URL[] = [];
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: (async (req: Request) => {
      seen.push(new URL(req.url));
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  });
  return { client, seen };
}

describe('HQ transfers / purchasing / stock health', () => {
  it('sends state, window and page; never an outlet id', async () => {
    const { client, seen } = recordingClient({
      transfers: { state: 'open' },
      purchasing: { outlets: [] },
      stockHealth: { outlets: [] },
    });
    await fetchHqTransfers(client, 'f1', { state: 'discrepancy', days: 92, offset: 50 });
    await fetchHqTransfers(client, 'f1', { state: 'open', days: 30 });
    await fetchHqPurchasing(client, 'f1');
    await fetchHqStockHealth(client, 'f1');
    expect(seen.map((u) => u.pathname)).toEqual([
      '/api/v1/franchise/f1/hq/transfers',
      '/api/v1/franchise/f1/hq/transfers',
      '/api/v1/franchise/f1/hq/purchasing',
      '/api/v1/franchise/f1/hq/stock-health',
    ]);
    expect(Object.fromEntries(seen[0]!.searchParams)).toEqual({
      state: 'discrepancy',
      days: '92',
      offset: '50',
      limit: '50',
    });
    expect(Object.fromEntries(seen[1]!.searchParams)).toEqual({
      state: 'open',
      days: '30',
      limit: '50',
    });
    for (const url of seen) expect(url.searchParams.has('businessId')).toBe(false);
  });

  it('reads the URL defensively', () => {
    expect(hqTransferStateFrom('in_transit')).toBe('in_transit');
    expect(hqTransferStateFrom('cancelled')).toBe('open');
    expect(hqTransferStateFrom(null)).toBe('open');
    expect(hqTransferDaysFrom('7')).toBe(7);
    expect(hqTransferDaysFrom('45')).toBe(30);
  });

  it('keeps HQ oversight figures in memory only', () => {
    expect(readClassOf(hqKeys.transfers('f1', { state: 'open', days: 30 }))).toBe('C');
    expect(readClassOf(hqKeys.purchasing('f1'))).toBe('C');
    expect(readClassOf(hqKeys.stockHealth('f1'))).toBe('C');
  });
});
