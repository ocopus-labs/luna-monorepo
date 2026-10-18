import { describe, expect, it, vi } from 'vitest';
import type { ShellNav, ShellNavItem } from '$lib/nav/tenant-nav';
import { navCodeTargets, preloadNavCode } from './preload-nav';

const item = (href: string, visibility: 'shown' | 'locked' = 'shown') =>
  ({ id: href, href, visibility }) as unknown as ShellNavItem;
const nav = (items: ShellNavItem[]): ShellNav =>
  ({ groups: [{ id: 'g', label: 'G', items }], bottom: [] }) as unknown as ShellNav;

describe('nav code preload (perf PR 4)', () => {
  it('targets every screen the person can open except the one on screen', () => {
    const n = nav([item('/r/a/orders'), item('/r/a/tables'), item('/r/a/gst', 'locked'), item('/r/a/orders')]);
    expect(navCodeTargets(n, '/r/a/orders')).toEqual(['/r/a/tables']);
  });

  it('waits for the screen to settle, loads each route once, and stops when asked', async () => {
    let fetching = 2;
    const client = { isFetching: () => (fetching > 0 ? fetching-- : 0) };
    const load = vi.fn(async (_href: string) => undefined);
    await preloadNavCode(['/x/1', '/x/2'], client, () => false, load);
    expect(fetching).toBe(0);
    expect(load.mock.calls.map((c) => c[0])).toEqual(['/x/1', '/x/2']);
    await preloadNavCode(['/x/1', '/x/2', '/x/3'], client, () => false, load);
    expect(load).toHaveBeenCalledTimes(3);
    const stopped = vi.fn(async (_href: string) => undefined);
    await preloadNavCode(['/x/4'], client, () => true, stopped);
    expect(stopped).not.toHaveBeenCalled();
  });
});
