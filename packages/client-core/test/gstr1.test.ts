import { describe, expect, it, vi } from 'vitest';
import { fetchGstr1Summary, gstr1FilePath, gstr1Keys } from '../src/finance/gstr1';

describe('RX-26 gstr1 client', () => {
  it('builds the file path with the period only', () => {
    expect(gstr1FilePath('b/1', '2026-10')).toBe(
      '/api/v1/business/b%2F1/tax/gstr1/file?period=2026-10',
    );
  });

  it('keys by business and period', () => {
    expect(gstr1Keys.summary('b1', '2026-10')).toEqual([
      'biz',
      'b1',
      'finance',
      'tax',
      'gstr1',
      '2026-10',
    ]);
  });

  it('reads the summary', async () => {
    const GET = vi.fn().mockResolvedValue({
      data: { summary: { gstin: 'X', period: '2026-10' } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    });
    const client = { api: { GET } } as never;
    await expect(fetchGstr1Summary(client, 'b1', '2026-10')).resolves.toMatchObject({
      period: '2026-10',
    });
    expect(GET).toHaveBeenCalledWith('/api/v1/business/{businessId}/tax/gstr1', {
      params: { path: { businessId: 'b1' }, query: { period: '2026-10' } },
    });
  });
});
