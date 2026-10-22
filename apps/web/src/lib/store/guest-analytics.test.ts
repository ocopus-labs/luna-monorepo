import { GUEST_ANALYTICS_NOTICE_VERSION } from '@ocopus/domain/browser';
import type { AnalyticsTransport } from '@ocopus/client-core/product-analytics';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/state', () => ({ page: { route: { id: null } } }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({}) }));

import {
  GUEST_ANALYTICS_KEY,
  GuestAnalytics,
  readGuestChoice,
  writeGuestChoice,
} from './guest-analytics.svelte';
import { GuestEngine } from './guest-analytics-engine';
import { loadGuestTransport } from './guest-analytics-runtime';

/**
 * Guest page analytics (PostHog plan PR 5): the choice, which transport an
 * event takes, and what the cookieless beacon sends.
 */

const MENU = '/(store)/order/[slug]/[table]';
const ONLINE = '/(store)/order-online/[slug]';
const TRACK = '/(store)/order/track/[token]';
const SHORT = '/(store)/t/[code]';
const CHECKOUT = '/(store)/order-online/[slug]/checkout';

/** This device's localStorage (node has none). */
function memoryStore(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  const store = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
  vi.stubGlobal('localStorage', store);
  return store;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  memoryStore();
});

function fakeTransport() {
  return {
    capture: vi.fn(),
    identify: vi.fn(),
    group: vi.fn(),
    reset: vi.fn(),
    optOut: vi.fn(),
    optIn: vi.fn(),
    replayContext: vi.fn(),
  } satisfies AnalyticsTransport;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { route?: string } = {}) {
  const transports = { lite: fakeTransport(), sdk: fakeTransport() };
  let release: () => void = () => undefined;
  const ready = new Promise<void>((r) => (release = r));
  const load = vi.fn(async (mode: 'lite' | 'sdk') => transports[mode]);
  const gate = new GuestAnalytics();
  const start = vi.fn(async () => {
    await ready;
    return new GuestEngine({ choice: () => gate.choice, load });
  });
  gate.configure({ start, route: o.route ?? MENU });
  return { gate, load, start, transports, release };
}

describe('guest analytics choice', () => {
  it('persists the choice for this notice version and asks again on a new one', () => {
    const store = memoryStore();
    expect(readGuestChoice()).toBeNull();
    writeGuestChoice(true);
    expect(JSON.parse(store.data.get(GUEST_ANALYTICS_KEY)!)).toEqual({
      v: GUEST_ANALYTICS_NOTICE_VERSION,
      granted: true,
    });
    expect(readGuestChoice()).toBe('granted');
    writeGuestChoice(false);
    expect(readGuestChoice()).toBe('denied');

    memoryStore({ [GUEST_ANALYTICS_KEY]: JSON.stringify({ v: '0.9', granted: true }) });
    expect(readGuestChoice()).toBeNull();
    memoryStore({ [GUEST_ANALYTICS_KEY]: 'nope' });
    expect(readGuestChoice()).toBeNull();
    vi.stubGlobal('localStorage', undefined);
    expect(readGuestChoice()).toBeNull();
    expect(() => writeGuestChoice(true)).not.toThrow();
  });

  it('asks only when configured and unanswered', () => {
    const fresh = new GuestAnalytics();
    expect(fresh.asking).toBe(false);
    const { gate } = setup();
    expect(gate.asking).toBe(true);
    gate.choose(false);
    expect(gate.asking).toBe(false);
    memoryStore({
      [GUEST_ANALYTICS_KEY]: JSON.stringify({ v: GUEST_ANALYTICS_NOTICE_VERSION, granted: false }),
    });
    const again = setup();
    expect(again.gate.asking).toBe(false);
    expect(again.gate.choice).toBe('denied');
  });
});

describe('guest analytics transports', () => {
  it('drops everything when not configured (no key)', async () => {
    const gate = new GuestAnalytics();
    gate.track('guest_item_added');
    gate.pageview(MENU);
    // Configured later: nothing from before is waiting.
    const start = vi.fn();
    gate.configure({ start });
    await tick();
    expect(start).not.toHaveBeenCalled();
  });

  it('queues calls until the page is idle, then starts the engine once, in order', async () => {
    const { gate, start, load, transports, release } = setup();
    gate.pageview(MENU);
    gate.track('guest_item_added');
    gate.track('guest_item_added');
    expect(start).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    release();
    await tick();
    await tick();
    expect(transports.lite.capture.mock.calls.map(([n]) => n)).toEqual([
      '$pageview',
      'guest_item_added',
      'guest_item_added',
    ]);
    expect(start).toHaveBeenCalledOnce();
  });

  it('drops everything offline', async () => {
    const { gate, start } = setup();
    vi.stubGlobal('navigator', { onLine: false });
    gate.track('guest_item_added');
    expect(start).not.toHaveBeenCalled();
  });

  it('before a choice: the cookieless beacon only, loaded after ready', async () => {
    const { gate, load, transports, release } = setup();
    gate.pageview(MENU);
    gate.track('guest_menu_viewed', { surface: 'qr' });
    await tick();
    expect(transports.lite.capture).not.toHaveBeenCalled();
    release();
    await tick();
    await tick();
    expect(load.mock.calls.map(([m]) => m)).toEqual(['lite']);
    expect(transports.lite.capture.mock.calls.map(([n]) => n)).toEqual([
      '$pageview',
      'guest_menu_viewed',
    ]);
    expect(transports.lite.capture.mock.calls[1]![1]).toMatchObject({
      surface: 'qr',
      __route: MENU,
    });
  });

  it('No thanks: cookieless only, the SDK never loads, even on a menu', async () => {
    const { gate, load, transports, release } = setup();
    gate.choose(false);
    release();
    gate.pageview(ONLINE);
    gate.track('guest_item_added');
    await tick();
    await tick();
    expect(load.mock.calls.map(([m]) => m)).toEqual(['lite']);
    expect(transports.sdk.capture).not.toHaveBeenCalled();
    expect(transports.lite.capture).toHaveBeenCalledTimes(2);
  });

  it('Allow: the SDK loads lazily on a menu and is never identified', async () => {
    const { gate, load, transports, release } = setup();
    gate.choose(true);
    gate.pageview(MENU);
    gate.track('guest_item_added');
    await tick();
    expect(load).not.toHaveBeenCalled();
    release();
    await tick();
    await tick();
    expect(load.mock.calls.map(([m]) => m)).toEqual(['sdk']);
    expect(transports.sdk.capture.mock.calls.map(([n]) => n)).toEqual([
      '$pageview',
      'guest_item_added',
    ]);
    expect(transports.sdk.identify).not.toHaveBeenCalled();
    expect(transports.sdk.group).not.toHaveBeenCalled();
    expect(transports.sdk.replayContext).toHaveBeenLastCalledWith({ allowed: true, route: MENU });
  });

  it('Allow on the tracker, a /t/ link or a checkout: no SDK there, the cookieless beacon counts', async () => {
    for (const route of [TRACK, SHORT, CHECKOUT]) {
      const { gate, load, transports, release } = setup({ route });
      gate.choose(true);
      release();
      gate.pageview(route);
      gate.track('guest_staff_called');
      await tick();
      await tick();
      expect(load.mock.calls.map(([m]) => m)).toEqual(['lite']);
      expect(transports.lite.capture).toHaveBeenCalledTimes(2);
    }
  });

  it('a running SDK stops recording off the menus, and opts out on No thanks', async () => {
    const { gate, transports, release } = setup();
    gate.choose(true);
    release();
    gate.pageview(MENU);
    await tick();
    await tick();
    gate.pageview(TRACK);
    expect(transports.sdk.replayContext).toHaveBeenLastCalledWith({ allowed: true, route: TRACK });
    gate.choose(false);
    expect(transports.sdk.optOut).toHaveBeenCalledOnce();
    expect(transports.sdk.replayContext).toHaveBeenLastCalledWith({ allowed: false, route: TRACK });
    gate.track('guest_item_added');
    await tick();
    await tick();
    // Both page views went through the running SDK; nothing after No thanks.
    expect(transports.sdk.capture.mock.calls.map(([n]) => n)).toEqual(['$pageview', '$pageview']);
    expect(transports.lite.capture.mock.calls.map(([n]) => n)).toEqual(['guest_item_added']);
  });
});

describe('the cookieless beacon (lite, real client-core transport)', () => {
  it('sends route templates with the cookieless sentinel and nothing that names the table', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    let route: string | null = MENU;
    const t = (await loadGuestTransport('lite', {
      key: 'phc_test',
      host: 'https://restaurant.example.in/ingest',
      replaySample: 0,
      route: () => route,
      granted: () => false,
      online: () => true,
      origin: 'https://restaurant.example.in',
      importLite: async () => {
        const lite = await import('@ocopus/client-core/product-analytics');
        return {
          ...lite,
          createLiteTransport: (o: Parameters<typeof lite.createLiteTransport>[0]) =>
            lite.createLiteTransport({ ...o, fetch: fetch as never, flushMs: 60_000 }),
        };
      },
    })) as AnalyticsTransport & { flush: () => Promise<void> };
    vi.stubGlobal('location', {
      href: 'https://restaurant.example.in/order/rohit-cafe/T7?t=SECRET#x',
      origin: 'https://restaurant.example.in',
    });
    t.identify('guest', { platform: 'web', distribution: 'web', locale: 'en' });
    t.capture('$pageview', { __route: MENU }, new Date());
    t.capture('guest_order_placed', { surface: 'qr', prepaid: false, __route: MENU }, new Date());
    route = TRACK;
    t.capture('guest_staff_called', { __route: TRACK, customerName: 'Asha' }, new Date());
    await t.flush();
    vi.unstubAllGlobals();

    const [url, init] = (fetch.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe('https://restaurant.example.in/ingest/batch/');
    const text = String(init.body);
    for (const secret of ['rohit-cafe', 'T7', 'SECRET', 'Asha', '#x'])
      expect(text).not.toContain(secret);
    const body = JSON.parse(text) as {
      batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[];
    };
    expect(body.batch.map((e) => e.event)).toEqual([
      '$pageview',
      'guest_order_placed',
      'guest_staff_called',
    ]);
    for (const e of body.batch) {
      expect(e.distinct_id).toBe('$posthog_cookieless');
      expect(e.properties).toMatchObject({
        $cookieless_mode: true,
        $process_person_profile: false,
        $host: 'restaurant.example.in',
      });
      expect(e.properties).not.toHaveProperty('$session_id');
      expect(e.properties).not.toHaveProperty('$set');
    }
    expect(body.batch[1]!.properties.$current_url).toBe(
      'https://restaurant.example.in/order/[slug]/[table]',
    );
    expect(body.batch[2]!.properties.$current_url).toBe(
      'https://restaurant.example.in/order/track/[token]',
    );
  });
});
