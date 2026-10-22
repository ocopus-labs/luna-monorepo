// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { defaultProductFlags } from '@ocopus/domain/browser';
import * as liteTransport from '@ocopus/client-core/product-analytics';
import {
  sanitizeEvent,
  type AnalyticsTransport,
  type CaptureLike,
} from '@ocopus/client-core/product-analytics';
import { AnalyticsGate, productAnalytics } from './gate';
// Static, like every other module here: a dynamic import inside a test body
// waits for Vite to transform the module, and under a full parallel run that
// wait (seen at 3.5 s) counts against the 5 s test timeout.
import { handleError } from '../../hooks.client';
import { createLoader } from './loader';
import {
  guestRecordableRoute,
  isKitchenRoute,
  recordableRoute,
  replayRate,
  sampleReplay,
} from './replay-policy';
import { PRIVATE_PAUSE_SELECTOR, createReplayControl } from './replay-control';
import { validateEnv } from '$lib/env-schema';

// PostHog plan PR 4: who is recorded, when the recorder runs, and client
// errors through the gate.

const POS = '/(protected)/[business]/[slug]/pos';
const KDS = '/(protected)/[business]/[slug]/kitchen-display';
const flags = defaultProductFlags();
const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

describe('replay policy (§1.10)', () => {
  it('Android: 0 unless replay_android, then every session; elsewhere the web rate', () => {
    expect(replayRate('capacitor-android', flags, 0.1)).toBe(0);
    expect(replayRate('capacitor-android', flags, 1)).toBe(0);
    expect(replayRate('capacitor-android', { ...flags, replay_android: true }, 0)).toBe(1);
    expect(replayRate('web', flags, 0.1)).toBe(0.1);
    expect(replayRate('tauri', flags, 0.25)).toBe(0.25);
    expect(replayRate('web', flags, 7)).toBe(1);
    expect(replayRate('web', flags, Number.NaN)).toBe(0);
  });

  it('records only staff screens: never the console, the kitchen display or a token route', () => {
    expect(recordableRoute(POS)).toBe(true);
    expect(recordableRoute('/(protected)/dashboard')).toBe(true);
    expect(recordableRoute('/(protected)/admin')).toBe(false);
    expect(recordableRoute('/(protected)/admin/businesses')).toBe(false);
    expect(recordableRoute(KDS)).toBe(false);
    expect(recordableRoute(`${KDS}/orders`)).toBe(false);
    expect(isKitchenRoute(`${KDS}/status`)).toBe(true);
    expect(recordableRoute('/(public)/invite/[token]')).toBe(false);
    expect(recordableRoute('/(store)/t/[code]')).toBe(false);
    expect(recordableRoute('/(auth)/login')).toBe(false);
    expect(recordableRoute(null)).toBe(false);
  });

  it('samples once per tab and rate; a tab that starts on the kitchen display is never sampled', () => {
    const store = memory();
    expect(sampleReplay(0.1, POS, { store, random: () => 0.05 })).toBe(true);
    // A reload keeps the answer, even with a different roll.
    expect(sampleReplay(0.1, POS, { store, random: () => 0.99 })).toBe(true);
    // A changed rate rolls again.
    expect(sampleReplay(0.2, POS, { store, random: () => 0.99 })).toBe(false);
    expect(sampleReplay(0, POS, { store: memory(), random: () => 0 })).toBe(false);
    expect(sampleReplay(1, KDS, { store: memory(), random: () => 0 })).toBe(false);
    expect(sampleReplay(1, '/(protected)/admin', { store: memory(), random: () => 0 })).toBe(false);
    expect(sampleReplay(1, POS, { store: null, random: () => 0.99 })).toBe(true);
  });
});

describe('loader: the replay chunk is imported only for a sampled session', () => {
  function deps(o: {
    runtime?: 'web' | 'tauri' | 'capacitor-android';
    replay?: boolean;
    sample?: number;
    route?: string;
    random?: number;
  }) {
    const options: unknown[] = [];
    const importSdk = vi.fn(async () => ({
      createPostHogTransport: (opts: unknown) => {
        options.push(opts);
        return {} as AnalyticsTransport;
      },
    }));
    const importReplay = vi.fn(async () => ({
      replayExtensions: { sessionRecording: class {} } as never,
    }));
    const importLite = vi.fn(async () => liteTransport);
    const load = createLoader({
      runtime: () => o.runtime ?? 'web',
      flags: () => ({ ...flags, replay_android: !!o.replay }),
      key: 'phc_test',
      host: 'https://p.rohitk06.in',
      uiHost: 'https://eu.posthog.com',
      userId: () => 'u1',
      origin: 'https://localhost',
      online: () => true,
      allowed: () => true,
      importSdk,
      importLite,
      importReplay,
      replaySample: o.sample ?? 0.1,
      route: () => o.route ?? POS,
      sample: { store: memory(), random: () => o.random ?? 0.5 },
    });
    return { load, importSdk, importReplay, importLite, options };
  }

  it('unsampled (9 in 10): the SDK without the replay chunk', async () => {
    const d = deps({ random: 0.5 });
    await d.load();
    expect(d.importSdk).toHaveBeenCalledTimes(1);
    expect(d.importReplay).not.toHaveBeenCalled();
    expect(d.options[0]).not.toHaveProperty('replay');
    expect(d.options[0]).toMatchObject({
      apiHost: 'https://p.rohitk06.in',
      uiHost: 'https://eu.posthog.com',
    });
  });

  it('sampled: the replay chunk next to the SDK, its extensions handed to init', async () => {
    const d = deps({ random: 0.01 });
    await d.load();
    expect(d.importReplay).toHaveBeenCalledTimes(1);
    expect(d.options[0]).toHaveProperty('replay.extensions.sessionRecording');
  });

  it('a tab that opens on the kitchen display is never sampled', async () => {
    const d = deps({ random: 0, sample: 1, route: KDS });
    await d.load();
    expect(d.importReplay).not.toHaveBeenCalled();
  });

  it('Android: lite only, never the SDK or the recorder, whatever the web rate', async () => {
    const d = deps({ runtime: 'capacitor-android', sample: 1, random: 0 });
    await d.load();
    expect(d.importLite).toHaveBeenCalledTimes(1);
    expect(d.importSdk).not.toHaveBeenCalled();
    expect(d.importReplay).not.toHaveBeenCalled();
  });

  it('Android with replay_android: the SDK and the recorder, every session', async () => {
    const d = deps({ runtime: 'capacitor-android', replay: true, sample: 0, random: 0.999 });
    await d.load();
    expect(d.importSdk).toHaveBeenCalledTimes(1);
    expect(d.importReplay).toHaveBeenCalledTimes(1);
  });

  it('a replay chunk that fails to load costs the recording, not the events', async () => {
    const d = deps({ random: 0 });
    d.importReplay.mockRejectedValueOnce(new Error('chunk'));
    await d.load();
    expect(d.importSdk).toHaveBeenCalledTimes(1);
    expect(d.options[0]).not.toHaveProperty('replay');
  });
});

describe('replay control: when a sampled session records', () => {
  function setup() {
    const calls: string[] = [];
    let setPrivate: (p: boolean) => void = () => undefined;
    let fireCap: () => void = () => undefined;
    const control = createReplayControl(
      { start: () => calls.push('start'), stop: () => calls.push('stop') },
      {
        watchPrivate: (onChange) => {
          setPrivate = onChange;
          onChange(false);
          return () => undefined;
        },
        setTimer: (fn) => ((fireCap = fn), 1),
        clearTimer: () => undefined,
      },
    );
    return { control, calls, setPrivate: (p: boolean) => setPrivate(p), cap: () => fireCap() };
  }

  it('starts on an allowed staff route and stops offline, on the KDS, on /admin and when blocked', () => {
    const { control, calls } = setup();
    expect(calls).toEqual([]);
    control.context({ allowed: true, route: POS });
    expect(calls).toEqual(['start']);
    control.context({ allowed: false, route: POS }); // offline, consent withdrawn, impersonated
    control.context({ allowed: true, route: POS }); // back online: restarts
    control.context({ allowed: true, route: KDS });
    control.context({ allowed: true, route: '/(protected)/admin' });
    control.context({ allowed: true, route: null }); // left the staff screens
    control.context({ allowed: true, route: POS });
    expect(calls).toEqual(['start', 'stop', 'start', 'stop', 'start']);
  });

  it('pauses while something private is on screen and resumes after', () => {
    const { control, calls, setPrivate } = setup();
    control.context({ allowed: true, route: POS });
    setPrivate(true);
    expect(control.recording).toBe(false);
    control.context({ allowed: true, route: '/(protected)/dashboard' }); // still private
    setPrivate(false);
    expect(calls).toEqual(['start', 'stop', 'start']);
  });

  it('stops for good after the session cap', () => {
    const { control, calls, cap } = setup();
    control.context({ allowed: true, route: POS });
    cap();
    control.context({ allowed: true, route: '/(protected)/dashboard' });
    expect(calls).toEqual(['start', 'stop']);
  });
});

describe('private screens pause recording (DOM)', () => {
  it('matches a private element in a dialog, or one marked pause, and nothing else', () => {
    const doc = document;
    const matches = (html: string) => {
      doc.body.innerHTML = html;
      return !!doc.querySelector(PRIVATE_PAUSE_SELECTOR);
    };
    expect(matches('<div data-private="pause">1 2 3</div>')).toBe(true);
    expect(matches('<div role="dialog"><div data-private></div></div>')).toBe(true);
    expect(matches('<div role="dialog" data-private></div>')).toBe(true);
    expect(matches('<div role="alertdialog"><input data-private></div>')).toBe(true);
    // A money field on a page isn't a reason to stop recording (it's blocked).
    expect(matches('<main><div data-private><input></div></main>')).toBe(false);
    expect(matches('<div role="dialog"><p>Note</p></div>')).toBe(false);
  });
});

describe('client errors through the gate (§1.11)', () => {
  function gateWith(now: { t: number }) {
    const gate = new AnalyticsGate(() => now.t);
    const sent: CaptureLike[] = [];
    const t: AnalyticsTransport = {
      capture: (event, properties) => {
        const out = sanitizeEvent(
          { event, properties },
          { online: () => true, origin: 'https://app.example.in' },
        );
        if (out) sent.push(out);
      },
      identify: () => undefined,
      group: () => undefined,
      reset: () => undefined,
      optOut: () => undefined,
      optIn: () => undefined,
    };
    let release: () => void = () => undefined;
    const go = async () => {
      release();
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    };
    const configure = () =>
      gate.configure({
        ready: () => new Promise<void>((r) => (release = r)),
        load: async () => t,
        person: () => ({ platform: 'web', distribution: 'web', locale: 'en' }),
      });
    return { gate, sent, go, configure };
  }

  it('holds up to 10 early errors until consent is known, then sends them', async () => {
    const now = { t: 0 };
    const { gate, sent, go, configure } = gateWith(now);
    for (let i = 0; i < 15; i++) gate.captureError(new Error(`early ${i}`), 'onerror');
    configure();
    gate.setUser('u1', true);
    await go();
    const values = sent.map((e) => (e.properties.$exception_list as { value: string }[])[0]!.value);
    expect(values).toHaveLength(10);
    expect(values[0]).toBe('early 5');
  });

  it('drops them the moment the answer is no', async () => {
    const { gate, sent, go, configure } = gateWith({ t: 0 });
    gate.captureError(new Error('early'), 'onerror');
    configure();
    gate.setUser('u1', false);
    gate.setConsent(true);
    await go();
    expect(sent).toEqual([]);
  });

  it('keeps nothing for a person known to have said no, even before the key is read', async () => {
    const { gate, sent, go, configure } = gateWith({ t: 0 });
    gate.setUser('u1', false);
    gate.captureError(new Error('while no'), 'onerror');
    configure();
    gate.setConsent(true);
    await go();
    expect(sent).toEqual([]);
  });

  it('keeps nothing while an admin acts as the person', async () => {
    const { gate, sent, go, configure } = gateWith({ t: 0 });
    gate.setBlocked({ impersonated: true, admin: false });
    gate.captureError(new Error('impersonated'), 'onerror');
    gate.setUser('u1', true);
    configure();
    gate.setBlocked({ impersonated: false, admin: false });
    await go();
    expect(sent).toEqual([]);
  });

  it('sends a fingerprint once a minute and at most 20 a minute, scrubbed', async () => {
    const now = { t: 0 };
    const { gate, sent, go, configure } = gateWith(now);
    configure();
    gate.setUser('u1', true);
    await go();
    for (let i = 0; i < 5; i++) gate.captureError(new Error('Call 9876543210 failed'), 'onerror');
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain('9876543210');
    for (let i = 0; i < 40; i++) gate.captureError(new Error(`distinct ${i}`), 'onerror');
    expect(sent).toHaveLength(20);
    now.t = 61_000;
    gate.captureError(new Error('Call 9876543210 failed'), 'onerror');
    expect(sent).toHaveLength(21);
  });
});

describe('SvelteKit handleError (hooks.client.ts)', () => {
  it('reports unexpected errors to the gate, not 404s, and keeps the default error', () => {
    const spy = vi.spyOn(productAnalytics, 'captureError');
    const event = {} as never;
    expect(
      handleError({ error: new Error('x'), event, status: 500, message: 'Internal Error' }),
    ).toBeUndefined();
    handleError({ error: new Error('nope'), event, status: 404, message: 'Not Found' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(expect.any(Error), 'sveltekit', false);
    spy.mockRestore();
  });
});

describe('env (PR 4)', () => {
  it('defaults: replay 0.1 on staff, 0.05 on guests, the EU app host', () => {
    const env = validateEnv({}, { production: false, dev: true });
    expect(env.publicEnv.PUBLIC_POSTHOG_REPLAY_SAMPLE).toBe(0.1);
    expect(env.publicEnv.PUBLIC_POSTHOG_GUEST_REPLAY_SAMPLE).toBe(0.05);
    expect(env.publicEnv.PUBLIC_POSTHOG_UI_HOST).toBe('https://eu.posthog.com');
  });

  it('accepts a managed proxy host and a rate in 0..1, refuses the rest', () => {
    const env = validateEnv(
      {
        PUBLIC_POSTHOG_KEY: 'phc_abcdefghijkl',
        PUBLIC_POSTHOG_HOST: 'https://p.rohitk06.in/',
        PUBLIC_POSTHOG_REPLAY_SAMPLE: '0.25',
        POSTHOG_INGEST_PROXY: 'off',
      },
      { production: false, dev: true },
    );
    expect(env.publicEnv.PUBLIC_POSTHOG_HOST).toBe('https://p.rohitk06.in');
    expect(env.publicEnv.PUBLIC_POSTHOG_REPLAY_SAMPLE).toBe(0.25);
    for (const bad of [
      { PUBLIC_POSTHOG_REPLAY_SAMPLE: '1.5' },
      { PUBLIC_POSTHOG_REPLAY_SAMPLE: 'often' },
      { PUBLIC_POSTHOG_UI_HOST: 'http://eu.posthog.com' },
    ]) {
      expect(() => validateEnv(bad, { production: false, dev: true })).toThrow();
    }
  });
});

describe('guest replay (PR 5)', () => {
  const MENU = '/(store)/order/[slug]/[table]';
  it('records only the two menus, never a checkout, the tracker, a /t/ link or staff screens', () => {
    expect(guestRecordableRoute(MENU)).toBe(true);
    expect(guestRecordableRoute('/(store)/order-online/[slug]')).toBe(true);
    for (const r of [
      '/(store)/order/[slug]/[table]/checkout',
      '/(store)/order-online/[slug]/checkout',
      '/(store)/order-online/[slug]/account',
      '/(store)/order/track/[token]',
      '/(store)/t/[code]',
      '/(store)/privacy/[slug]',
      POS,
      null,
    ])
      expect(guestRecordableRoute(r)).toBe(false);
  });

  it('samples a guest tab only when it starts on a menu, kept under its own key', () => {
    const store = memory();
    const deps = { store, random: () => 0, recordable: guestRecordableRoute, key: 'g' };
    expect(sampleReplay(0.05, '/(store)/order/track/[token]', deps)).toBe(false);
    expect(sampleReplay(0.05, MENU, deps)).toBe(true);
    expect(store.getItem('g')).toBe('0.05:1');
    expect(store.getItem('ocopus:replay-sample')).toBeNull();
  });

  it('a guest replay control stops on the checkout', () => {
    const driver = { start: vi.fn(), stop: vi.fn() };
    const c = createReplayControl(driver, {
      watchPrivate: () => () => undefined,
      recordable: guestRecordableRoute,
    });
    c.context({ allowed: true, route: MENU });
    expect(c.recording).toBe(true);
    c.context({ allowed: true, route: '/(store)/order/[slug]/[table]/checkout' });
    expect(c.recording).toBe(false);
    expect(driver.stop).toHaveBeenCalledOnce();
    c.dispose();
  });
});
