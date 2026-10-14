import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardOfflineWrite, offlineMode } from './read-only.svelte';

describe('offline read-only guard (READ-08)', () => {
  afterEach(() => offlineMode.leave());

  it('refuses every write while offline read only, like a dropped connection', async () => {
    const base = vi.fn(async () => new Response('{}'));
    const guarded = guardOfflineWrite(base as unknown as typeof fetch);
    offlineMode.enter();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(guarded('https://api.example.in/x', { method })).rejects.toBeInstanceOf(TypeError);
    }
    await expect(
      guarded(new Request('https://api.example.in/x', { method: 'POST' })),
    ).rejects.toBeInstanceOf(TypeError);
    expect(base).not.toHaveBeenCalled();
    await guarded('https://api.example.in/x');
    await guarded('https://api.example.in/x', { method: 'GET' });
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('lets writes through once a server answered again', async () => {
    const base = vi.fn(async () => new Response('{}'));
    const guarded = guardOfflineWrite(base as unknown as typeof fetch);
    offlineMode.enter();
    offlineMode.leave();
    await guarded('https://api.example.in/x', { method: 'POST' });
    expect(base).toHaveBeenCalledTimes(1);
  });
});
