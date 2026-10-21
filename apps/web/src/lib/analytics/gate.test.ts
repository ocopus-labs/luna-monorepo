import { describe, expect, it, vi } from 'vitest';
import { defaultProductFlags } from '@ocopus/domain/browser';
import type { AnalyticsTransport } from '@ocopus/client-core/product-analytics';
import { AnalyticsGate } from './gate';
import { createLoader, useLiteTransport } from './loader';
import { settingsArea } from './events';

function fakeTransport() {
  const calls: unknown[][] = [];
  const t: AnalyticsTransport = {
    capture: (...a) => void calls.push(['capture', a[0], a[1]]),
    identify: (...a) => void calls.push(['identify', ...a]),
    group: (...a) => void calls.push(['group', ...a]),
    reset: () => void calls.push(['reset']),
    optOut: () => void calls.push(['optOut']),
    optIn: () => void calls.push(['optIn']),
  };
  return { t, calls, captured: () => calls.filter((c) => c[0] === 'capture').map((c) => c[1]) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const person = { platform: 'web', distribution: 'web', locale: 'en' };

function setup() {
  const gate = new AnalyticsGate();
  const fake = fakeTransport();
  const load = vi.fn(async () => fake.t);
  let release: () => void = () => undefined;
  const ready = vi.fn(() => new Promise<void>((r) => (release = r)));
  gate.configure({ ready, load, person: () => person });
  return { gate, fake, load, ready, go: async () => (release(), await flush(), await flush()) };
}

describe('AnalyticsGate: nothing without consent (PostHog plan PR 3)', () => {
  it('without a key (never configured) drops everything and loads nothing', () => {
    const gate = new AnalyticsGate();
    gate.setUser('u1', true);
    gate.track('kds_ticket_bumped');
    expect(gate.allowed).toBe(false);
    expect(gate.loaded).toBe(false);
  });

  it('never imports or sends before consent, and drops (never buffers) unconsented events', async () => {
    const { gate, load, ready, fake, go } = setup();
    gate.setUser('u1', false);
    gate.track('kds_ticket_bumped');
    gate.pageview('/(protected)/dashboard');
    await flush();
    expect(ready).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    gate.setConsent(true);
    await go();
    expect(load).toHaveBeenCalledTimes(1);
    expect(fake.captured()).toEqual([]); // the earlier events were dropped
    gate.track('kds_ticket_bumped');
    expect(fake.captured()).toEqual(['kds_ticket_bumped']);
  });

  it('waits for ready(), then identifies, groups and flushes in order', async () => {
    const { gate, fake, load, go } = setup();
    gate.setUser('u1', true);
    gate.setBusiness({
      id: 'b1',
      role: 'manager',
      props: { business_type: 'restaurant', plan_tier: 'free' },
    });
    gate.pageview('/(protected)/[business]/[slug]/pos');
    gate.track('pos_order_submitted', { order_type: 'dine_in', offline: false });
    await flush();
    expect(load).not.toHaveBeenCalled();
    await go();
    expect(fake.calls.map((c) => c[0])).toEqual(['identify', 'group', 'capture', 'capture']);
    expect(fake.calls[0]).toEqual(['identify', 'u1', person]);
    const [, , props] = fake.calls[3]!;
    expect(props).toMatchObject({
      order_type: 'dine_in',
      role: 'manager',
      __route: '/(protected)/[business]/[slug]/pos',
    });
  });

  it('keeps at most 50 events and 10 errors while loading', async () => {
    const { gate, fake, go } = setup();
    gate.setUser('u1', true);
    for (let i = 0; i < 80; i++) gate.track('kds_ticket_bumped');
    for (let i = 0; i < 30; i++)
      gate.captureException({ $exception_list: [{ type: 'Error', value: `e${i}` }] });
    await go();
    const captured = fake.captured();
    expect(captured.filter((n) => n === 'kds_ticket_bumped')).toHaveLength(50);
    expect(captured.filter((n) => n === '$exception')).toHaveLength(10);
  });

  it('never loads while an admin acts as the person, or on the platform console', async () => {
    for (const blocked of [
      { impersonated: true, admin: false },
      { impersonated: false, admin: true },
    ]) {
      const { gate, load, go } = setup();
      gate.setBlocked(blocked);
      gate.setUser('u1', true);
      gate.track('kds_ticket_bumped');
      await go();
      expect(load).not.toHaveBeenCalled();
    }
  });

  it('drops events offline and loads nothing until back online', async () => {
    const { gate, load, fake, go } = setup();
    gate.setOnline(false);
    gate.setUser('u1', true);
    gate.track('kds_ticket_bumped');
    await go();
    expect(load).not.toHaveBeenCalled();
    gate.setOnline(true);
    await go();
    expect(load).toHaveBeenCalledTimes(1);
    expect(fake.captured()).toEqual([]);
    gate.setOnline(false);
    gate.track('kds_ticket_bumped');
    gate.setOnline(true);
    expect(fake.captured()).toEqual([]);
  });

  it('withdrawal opts the transport out at once and sends nothing after', async () => {
    const { gate, fake, go } = setup();
    gate.setUser('u1', true);
    await go();
    gate.track('kds_ticket_bumped');
    gate.setConsent(false);
    gate.track('kds_ticket_bumped');
    gate.pageview('/(protected)/dashboard');
    expect(fake.calls.map((c) => c[0])).toEqual(['identify', 'capture', 'optOut']);
    // Given again: opted back in and identified before anything is sent.
    gate.setConsent(true);
    gate.track('menu_item_created');
    expect(fake.calls.slice(3).map((c) => c[0])).toEqual(['optIn', 'identify', 'capture']);
  });

  it('a new person on the device resets; identified again only with their own consent', async () => {
    const { gate, fake, go } = setup();
    gate.setUser('u1', true);
    await go();
    gate.setUser('u2', false);
    gate.track('kds_ticket_bumped');
    expect(fake.calls.map((c) => c[0])).toEqual(['identify', 'reset']);
    gate.setUser('u3', true);
    gate.track('kds_ticket_bumped');
    expect(fake.calls.slice(2)).toEqual([
      ['reset'],
      ['identify', 'u3', person],
      ['capture', 'kds_ticket_bumped', expect.any(Object)],
    ]);
  });

  it('an unknown consent (not read) keeps the same person’s answer, and is a no for someone new', async () => {
    const { gate, go, fake } = setup();
    gate.setUser('u1', true);
    gate.setUser('u1', null);
    await go();
    expect(gate.allowed).toBe(true);
    gate.setUser('u2', null);
    expect(gate.allowed).toBe(false);
    gate.track('kds_ticket_bumped');
    expect(fake.captured()).toEqual([]);
  });

  it('sign-out forgets the person and needs consent again', async () => {
    const { gate, fake, go } = setup();
    gate.setUser('u1', true);
    await go();
    gate.reset();
    gate.track('kds_ticket_bumped');
    expect(gate.allowed).toBe(false);
    expect(fake.calls.map((c) => c[0])).toEqual(['identify', 'reset']);
  });

  it('a transport that throws never breaks the caller', async () => {
    const gate = new AnalyticsGate();
    const t = fakeTransport().t;
    t.capture = () => {
      throw new Error('boom');
    };
    gate.configure({ ready: async () => undefined, load: async () => t, person: () => person });
    gate.setUser('u1', true);
    await flush();
    await flush();
    expect(() => gate.track('kds_ticket_bumped')).not.toThrow();
  });
});

describe('loader: the Android app never loads posthog-js', () => {
  const flags = defaultProductFlags();

  it('picks the lite transport on Android unless replay_android is on', () => {
    expect(useLiteTransport('capacitor-android', flags)).toBe(true);
    expect(useLiteTransport('capacitor-android', { ...flags, replay_android: true })).toBe(false);
    expect(useLiteTransport('web', flags)).toBe(false);
    expect(useLiteTransport('tauri', flags)).toBe(false);
  });

  function deps(runtime: 'capacitor-android' | 'web' | 'tauri', replay = false) {
    const importSdk = vi.fn(async () => ({ createPostHogTransport: () => fakeTransport().t }));
    const importLite = vi.fn(() => import('@ocopus/client-core/product-analytics'));
    const load = createLoader({
      runtime: () => runtime,
      flags: () => ({ ...flags, replay_android: replay }),
      key: 'phc_test',
      host: 'https://eu.i.posthog.com',
      userId: () => 'u1',
      origin: 'https://localhost',
      online: () => true,
      allowed: () => true,
      importSdk,
      importLite,
    });
    return { load, importSdk, importLite };
  }

  it('Android: imports only the lite transport', async () => {
    const d = deps('capacitor-android');
    const t = await d.load();
    expect(d.importLite).toHaveBeenCalledTimes(1);
    expect(d.importSdk).not.toHaveBeenCalled();
    expect(typeof (t as { flush?: unknown }).flush).toBe('function');
  }, 30_000);

  it('Android with replay_android, the web and Windows: the full SDK', async () => {
    for (const d of [deps('capacitor-android', true), deps('web'), deps('tauri')]) {
      await d.load();
      expect(d.importSdk).toHaveBeenCalledTimes(1);
      expect(d.importLite).not.toHaveBeenCalled();
    }
  });
});

describe('settingsArea', () => {
  it('maps the settings route to its catalog area', () => {
    const base = '/(protected)/[business]/[slug]/settings';
    expect(settingsArea(base)).toBe('general');
    expect(settingsArea(`${base}/tax`)).toBe('taxes');
    expect(settingsArea(`${base}/guest-pages`)).toBe('guest_pages');
    expect(settingsArea(`${base}/payments/credentials`)).toBe('payments');
    expect(settingsArea(`${base}/loyalty`)).toBe('other');
    expect(settingsArea('/(protected)/dashboard')).toBe('other');
  });
});
