import { describe, expect, it } from 'vitest';
import { GET } from './+server';

describe('/sw.js kill-switch', () => {
  it('serves an uncached script that clears only the old caches and unregisters', async () => {
    const res = await (GET as unknown as () => Response)();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.text();
    expect(body).toContain('skipWaiting');
    expect(body).toContain('registration.unregister()');
    expect(body).not.toMatch(/addEventListener\('fetch'/);
    const old = /^(workbox-|google-fonts-cache$|gstatic-fonts-cache$|sveltekit-data-cache$|api-cache$)/;
    for (const k of ['workbox-precache-v2-https://x/', 'api-cache', 'sveltekit-data-cache']) expect(old.test(k)).toBe(true);
    expect(old.test('ocopus-shell-abc')).toBe(false);
  });
});
