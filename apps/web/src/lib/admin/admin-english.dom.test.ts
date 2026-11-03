// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * Confirmed product rule (user 2026-11-03): "admin will always be in
 * English". A super admin whose device is set to Hindi still gets an
 * English console, including the words the shared `@ocopus/ui` parts draw
 * themselves (the table pager, empty states). Leaving the console gives the
 * device's Hindi back, so nothing about the person's choice is changed.
 */
const h = vi.hoisted(() => {
  // client-core's root pulls the ESC/POS encoder, which wants a canvas global.
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  // This device chose Hindi; the console is opened at /admin/businesses.
  localStorage.setItem('ocopus:device-locale', 'hi');
  document.documentElement.lang = 'hi';
  window.history.replaceState({}, '', '/admin/businesses');
  return { url: new URL('https://app.test/admin/businesses'), client: null as unknown };
});
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return h.url;
    },
    params: {},
    state: {},
  },
}));
vi.mock('$app/navigation', () => ({
  goto: () => Promise.resolve(),
  invalidate: () => Promise.resolve(),
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$lib/env', () => ({
  publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna', PUBLIC_API_BASE: '' }),
}));

import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import { i18n } from '$lib/i18n/locale.svelte';
import AdminPageHarness from './test/AdminPageHarness.svelte';
import BusinessesPage from '../../routes/(protected)/admin/businesses/+page.svelte';

const business = {
  id: 'b1',
  name: 'Masala Junction',
  logo: null,
  slug: 'masala-junction',
  type: 'restaurant',
  status: 'active',
  createdAt: '2026-11-01T06:30:00.000Z',
  owner: { id: 'u1', name: 'Ravi', email: 'ravi@example.test' },
  billing: { plan: 'Pro', slug: 'pro', status: 'trialing', source: 'trial' },
  _count: {},
};

h.client = createStaffClient({
  baseUrl: 'https://api.test',
  fetch: (async (req: Request) => {
    const path = new URL(req.url).pathname;
    const body = path.endsWith('/admin/businesses')
      ? {
          data: [business],
          total: 1,
          page: 1,
          limit: 25,
          totalPages: 1,
          asOf: '2026-11-03T10:00:00.000Z',
        }
      : path.endsWith('/admin/plans')
        ? { plans: [] }
        : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch,
});

async function settle() {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

let app: Record<string, unknown> | null = null;
afterAll(() => {
  if (app) unmount(app);
});

describe('the admin console is English only', () => {
  it('renders an admin page in English on a device set to Hindi, and gives Hindi back after', async () => {
    i18n.start();
    const target = document.createElement('div');
    document.body.appendChild(target);
    app = mount(AdminPageHarness, {
      target,
      props: { client: createQueryClient(), page: BusinessesPage as never },
    });
    await settle();

    expect(i18n.locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    const text = target.textContent ?? '';
    expect(text).toContain('Masala Junction');
    // The shared table's own words (`m.ui_datatable_*`) follow the pin.
    expect(text).toContain('Rows per page');
    expect(text).not.toMatch(/[ऀ-ॿ]/); // no Devanagari anywhere

    unmount(app);
    app = null;
    await settle();
    // Out of the console the device's own choice applies again.
    expect(i18n.locale).toBe('hi');
  });
});
