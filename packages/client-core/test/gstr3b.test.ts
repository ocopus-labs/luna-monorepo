import { describe, expect, it, vi } from 'vitest';
import {
  fetchGstr3bSummary,
  gstr3bFilePath,
  gstr3bKeys,
  itcRegisterPath,
} from '../src/finance/gstr3b';

describe('RX-27 gstr3b client', () => {
  it('builds the file and register paths with the period only', () => {
    expect(gstr3bFilePath('b/1', '2026-10')).toBe(
      '/api/v1/business/b%2F1/tax/gstr3b/file?period=2026-10',
    );
    expect(itcRegisterPath('b1', '2026-10')).toBe(
      '/api/v1/business/b1/tax/gstr3b/itc-register?period=2026-10',
    );
  });

  it('keys by business and period', () => {
    expect(gstr3bKeys.summary('b1', '2026-10')).toEqual([
      'biz',
      'b1',
      'finance',
      'tax',
      'gstr3b',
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
    await expect(fetchGstr3bSummary(client, 'b1', '2026-10')).resolves.toMatchObject({
      period: '2026-10',
    });
    expect(GET).toHaveBeenCalledWith('/api/v1/business/{businessId}/tax/gstr3b', {
      params: { path: { businessId: 'b1' }, query: { period: '2026-10' } },
    });
  });
});
