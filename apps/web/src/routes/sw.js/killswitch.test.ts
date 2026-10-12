import { describe, expect, it } from 'vitest';
import { OLD_FOREIGN_CACHES } from '$lib/pwa/cache-policy';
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
    // The same list our own worker's activate deletes (cache-policy.ts).
    expect(body).toContain(OLD_FOREIGN_CACHES.toString());
    const old = /^(workbox-|google-fonts-cache$|gstatic-fonts-cache$|sveltekit-data-cache$|api-cache$)/;
    for (const k of ['workbox-precache-v2-https://x/', 'api-cache', 'sveltekit-data-cache']) expect(old.test(k)).toBe(true);
    expect(old.test('ocopus-shell-abc')).toBe(false);
  });
});
