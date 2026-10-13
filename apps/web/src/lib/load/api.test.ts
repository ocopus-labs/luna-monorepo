import { describe, expect, it, vi } from 'vitest';
import { fetchMaintenance } from '@ocopus/client-core';
import { loadApi, loadApiBase } from './api';

describe('universal load API access (TAURI-02)', () => {
  it('calls the page origin during SSR (handleFetch forwards it) and PUBLIC_API_BASE in the browser', () => {
    const url = new URL('http://app.test/restaurant/acme/pos');
    expect(loadApiBase(url, false)).toBe('http://app.test');
    expect(loadApiBase(url, true)).toBe('');
  });

  it("goes through the load's own fetch, so SSR responses are reused on hydration", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const href = input instanceof Request ? input.url : String(input);
      return new Response(href.endsWith('/get-session') ? 'null' : JSON.stringify({ on: false }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const api = loadApi({
      fetch: fetch as typeof globalThis.fetch,
      url: new URL('http://app.test/x'),
    });
    expect(await api.auth.getSession()).toBeNull();
    await fetchMaintenance(api.public);
    const urls = fetch.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input),
    );
    expect(urls.every((u) => new URL(u).origin === 'http://app.test')).toBe(true);
    expect(urls[0]).toMatch(/\/auth\/get-session$/);
    expect(urls[1]).toMatch(/\/v1\/maintenance$/);
    const anonymous = fetch.mock.calls[1]![0] as Request;
    expect(anonymous.credentials).toBe('omit');
  });
});
