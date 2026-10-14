import { describe, expect, it, vi } from 'vitest';
import { createStaffClient } from '../src/http/clients';
import { changeCursorUsable, drainChanges, fetchChanges } from '../src/read/changes';

// OFF-02a: the typed `pos/changes` read. Applying the changes is OFF-02c.

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const C0 = '00000000000000000100.0000000000000000000';
const C1 = '00000000000000000200.0000000000000000005';
const C2 = '00000000000000000300.0000000000000000000';

describe('pos change feed client (OFF-02a)', () => {
  it('reads one page with the cursor and limit', async () => {
    const fetch = vi.fn(async (_req: Request) =>
      json(200, { cursor: C1, more: false, changes: [{ entity: 'menu', entityId: 'm', op: 'upsert', version: 3 }] }),
    );
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const res = await fetchChanges(client, 'b1', C0, 100);
    expect(res).toEqual({
      kind: 'page',
      page: { cursor: C1, more: false, changes: [{ entity: 'menu', entityId: 'm', op: 'upsert', version: 3 }] },
    });
    const url = new URL((fetch.mock.calls[0][0] as Request).url);
    expect(url.pathname).toBe('/api/v1/business/b1/pos/changes');
    expect(url.searchParams.get('since')).toBe(C0);
    expect(url.searchParams.get('limit')).toBe('100');
  });

  it('turns 410 CHANGES_CURSOR_EXPIRED into a refetch signal', async () => {
    const client = createStaffClient({
      baseUrl: 'https://api.test',
      fetch: vi.fn(async () => json(410, { statusCode: 410, code: 'CHANGES_CURSOR_EXPIRED', message: 'old' })),
    });
    await expect(fetchChanges(client, 'b1', C0)).resolves.toEqual({ kind: 'expired' });
  });

  it('drains pages until more is false', async () => {
    const pages = [
      { cursor: C1, more: true, changes: [{ entity: 'order', entityId: 'o1', op: 'upsert', version: 1 }] },
      { cursor: C2, more: false, changes: [{ entity: 'order', entityId: 'o2', op: 'delete', version: 2 }] },
    ];
    const fetch = vi.fn(async () => json(200, pages.shift()));
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const res = await drainChanges(client, 'b1', C0);
    expect(res).toMatchObject({ kind: 'done', cursor: C2, more: false });
    expect(res.kind === 'done' && res.changes.map((c) => c.entityId)).toEqual(['o1', 'o2']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a stored cursor is usable only at or after minCursor', () => {
    expect(changeCursorUsable(C1, C0)).toBe(true);
    expect(changeCursorUsable(C1, C1)).toBe(true);
    expect(changeCursorUsable(C0, C1)).toBe(false);
    expect(changeCursorUsable(null, C0)).toBe(false);
  });
});
