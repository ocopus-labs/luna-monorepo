import { describe, expect, it, vi } from 'vitest';
import type { PushConfig, PushDevice, PushSubscriptionInput } from '@ocopus/client-core';
import { base64UrlToBytes, bytesToBase64Url, type WebPushState } from './push-device';
import { createWebPush, type BrowserSubscription, type WebPushDeps } from './push.svelte';

// PUSH-07 (pwa-brief §6.7, §6.9): support detection, turning on and off,
// the start-up resubscribe on a rotated key or endpoint, the daily re-PUT,
// and sign-out step 2b.

const KEY_A = bytesToBase64Url(new Uint8Array(65).fill(4));
const KEY_B = bytesToBase64Url(new Uint8Array(65).fill(7));
const DAY = 24 * 60 * 60 * 1000;

function fakeSub(endpoint: string, key: string | null): BrowserSubscription & { unsubscribed: boolean } {
  const sub = {
    endpoint,
    unsubscribed: false,
    options: { applicationServerKey: key ? base64UrlToBytes(key).buffer : null },
    toJSON: () => ({
      endpoint,
      expirationTime: null,
      keys: { p256dh: 'p'.repeat(87), auth: 'auth-secret-1234' },
    }),
    unsubscribe: async () => {
      sub.unsubscribed = true;
      return true;
    },
  };
  return sub;
}

function device(id: string, businessIds: string[] = []): PushDevice {
  return {
    id,
    channel: 'webpush',
    deviceLabel: 'Windows · Chrome',
    platform: 'windows',
    browser: 'chrome',
    standalone: false,
    appVersion: null,
    deviceId: null,
    createdAt: '2026-10-13T00:00:00.000Z',
    lastSuccessAt: null,
    failureCount: 0,
    disabled: false,
    businessIds,
  } as unknown as PushDevice;
}

interface Harness {
  deps: WebPushDeps;
  state: { value: WebPushState | null };
  browserSub: { value: (BrowserSubscription & { unsubscribed: boolean }) | null };
  upserts: PushSubscriptionInput[];
  server: Map<string, PushDevice>;
  permission: { value: NotificationPermission };
  calls: string[];
}

function harness(
  opts: {
    config?: Partial<PushConfig>;
    permission?: NotificationPermission;
    afterPrompt?: NotificationPermission;
    pushApi?: boolean;
    worker?: boolean;
    install?: { installPlatform: 'ios-safari' | 'desktop-chromium' | 'android'; installed: boolean };
    now?: number;
  } = {},
): Harness {
  const state = { value: null as WebPushState | null };
  const browserSub = { value: null as (BrowserSubscription & { unsubscribed: boolean }) | null };
  const upserts: PushSubscriptionInput[] = [];
  const server = new Map<string, PushDevice>();
  const permission = { value: opts.permission ?? 'default' };
  const calls: string[] = [];
  let seq = 0;
  const config: PushConfig = {
    enabled: true,
    vapidPublicKey: KEY_A,
    channels: { webpush: true, fcm: false, apns: false },
    ...opts.config,
  } as PushConfig;
  const deps: WebPushDeps = {
    now: () => opts.now ?? 10 * DAY,
    api: {
      config: async () => config,
      upsert: async (input) => {
        upserts.push(input);
        calls.push('upsert');
        // The server moves the row of `previousEndpoint` (same owner).
        const existing = [...server.values()].find(
          (d) =>
            (d as unknown as { endpoint: string }).endpoint ===
            (input.previousEndpoint ?? input.endpoint),
        );
        const id = existing?.id ?? `sub-${++seq}`;
        const row = { ...(existing ?? device(id)), endpoint: input.endpoint } as PushDevice;
        server.set(id, row);
        return row;
      },
      list: async () => {
        calls.push('list');
        return [...server.values()];
      },
      remove: async (id) => {
        calls.push(`remove:${id}`);
        server.delete(id);
      },
      enableBusiness: async (businessId, subscriptionId) => {
        calls.push(`enable:${businessId}:${subscriptionId}`);
      },
      test: async () => undefined,
    },
    browser: {
      pushApi: () => opts.pushApi ?? true,
      permission: () => permission.value,
      requestPermission: vi.fn(async () => {
        calls.push('prompt');
        permission.value = opts.afterPrompt ?? 'granted';
        return permission.value;
      }),
      pushManager: async () =>
        opts.worker === false
          ? null
          : {
              getSubscription: async () => browserSub.value,
              subscribe: async (o) => {
                calls.push('subscribe');
                browserSub.value = fakeSub(
                  `https://fcm.googleapis.com/fcm/send/ep-${++seq}`,
                  bytesToBase64Url(o.applicationServerKey),
                );
                return browserSub.value;
              },
            },
      support: () => opts.install ?? { installPlatform: 'desktop-chromium', installed: false },
      describe: async () => ({
        label: 'Windows · Chrome',
        platform: 'windows',
        browser: 'chrome',
        standalone: false,
      }),
    },
    store: {
      get: () => state.value,
      set: (s) => (state.value = s),
      clear: () => (state.value = null),
    },
  };
  return { deps, state, browserSub, upserts, server, permission, calls };
}

describe('support detection', () => {
  it('hides the row when the server has no Web Push keys', async () => {
    const h = harness({ config: { enabled: false, vapidPublicKey: null } });
    expect(await createWebPush(h.deps).start('u1')).toBe('hidden');
  });

  it('says unsupported without the Push API or an active worker', async () => {
    expect(await createWebPush(harness({ pushApi: false }).deps).start('u1')).toBe('unsupported');
    expect(await createWebPush(harness({ worker: false }).deps).start('u1')).toBe('unsupported');
  });

  it('iOS needs the Home Screen app; installed, it is supported', async () => {
    const safari = harness({
      pushApi: false,
      install: { installPlatform: 'ios-safari', installed: false },
    });
    expect(await createWebPush(safari.deps).start('u1')).toBe('ios-install');
    const homeScreen = harness({ install: { installPlatform: 'ios-safari', installed: true } });
    expect(await createWebPush(homeScreen.deps).start('u1')).toBe('default');
  });

  it('shows the denied state and never prompts on start', async () => {
    const h = harness({ permission: 'denied' });
    expect(await createWebPush(h.deps).start('u1')).toBe('denied');
    expect(h.deps.browser.requestPermission).not.toHaveBeenCalled();
  });

  it('never subscribes silently when alerts were not turned on here', async () => {
    const h = harness({ permission: 'granted' });
    expect(await createWebPush(h.deps).start('u1')).toBe('default');
    expect(h.calls).toEqual([]);
  });
});

describe('turning on and off', () => {
  it('asks, subscribes, registers, remembers the id and enables the current business', async () => {
    const h = harness();
    const push = createWebPush(h.deps);
    expect(await push.turnOn('u1', 'biz-1')).toBe('subscribed');
    expect(h.calls).toEqual(['prompt', 'subscribe', 'upsert', 'enable:biz-1:sub-2']);
    expect(h.upserts[0]).toMatchObject({
      channel: 'webpush',
      browser: 'chrome',
      platform: 'windows',
      keys: { p256dh: expect.any(String), auth: 'auth-secret-1234' },
    });
    expect(h.state.value).toMatchObject({ subscriptionId: 'sub-2', userId: 'u1', vapidPublicKey: KEY_A });
    expect(push.subscriptionId).toBe('sub-2');
  });

  it('a dismissed prompt changes nothing; a refusal is the denied state', async () => {
    const dismissed = harness({ afterPrompt: 'default' });
    expect(await createWebPush(dismissed.deps).turnOn('u1', null)).toBe('default');
    expect(dismissed.calls).toEqual(['prompt']);
    const refused = harness({ afterPrompt: 'denied' });
    expect(await createWebPush(refused.deps).turnOn('u1', null)).toBe('denied');
  });

  it('a failed registration is the error state, with the reason kept', async () => {
    const h = harness();
    h.deps.api.upsert = async () => {
      throw new Error('Server unavailable');
    };
    const push = createWebPush(h.deps);
    expect(await push.turnOn('u1', null)).toBe('error');
    expect(push.failure).toBe('Server unavailable');
  });

  it('turn off unsubscribes, deletes the server row and forgets the id', async () => {
    const h = harness();
    const push = createWebPush(h.deps);
    await push.turnOn('u1', null);
    const sub = h.browserSub.value!;
    await push.turnOff();
    expect(sub.unsubscribed).toBe(true);
    expect(h.calls).toContain('remove:sub-2');
    expect(h.state.value).toBeNull();
    expect(push.status).toBe('default');
  });
});

describe('start-up re-registration (§6.7)', () => {
  async function subscribed(now = 10 * DAY) {
    const h = harness({ now });
    const push = createWebPush(h.deps);
    await push.turnOn('u1', null);
    h.calls.length = 0;
    return { h, push };
  }

  it('up to date: no request at all', async () => {
    const { h, push } = await subscribed();
    expect(await push.start('u1')).toBe('subscribed');
    expect(h.calls).toEqual([]);
  });

  it('resubscribes when the VAPID key changed, moving the same server row', async () => {
    const { h } = await subscribed();
    const old = fakeSub('https://fcm.googleapis.com/fcm/send/made-with-key-a', KEY_A);
    const rotated = harness({ now: 10 * DAY, permission: 'granted', config: { vapidPublicKey: KEY_B } });
    // Same browser and server, new key on the server.
    rotated.state.value = { ...h.state.value!, endpoint: old.endpoint };
    rotated.browserSub.value = old;
    rotated.server.set('sub-2', { ...h.server.get('sub-2')!, endpoint: old.endpoint } as PushDevice);
    const push = createWebPush(rotated.deps);
    expect(await push.start('u1')).toBe('subscribed');
    expect(old.unsubscribed).toBe(true);
    expect(rotated.calls).toEqual(['list', 'subscribe', 'upsert']);
    expect(rotated.upserts[0]!.previousEndpoint).toBe(old.endpoint);
    expect(rotated.state.value).toMatchObject({ subscriptionId: 'sub-2', vapidPublicKey: KEY_B });
    expect(bytesToBase64Url(rotated.browserSub.value!.options.applicationServerKey!)).toBe(KEY_B);
  });

  it('re-registers a rotated endpoint with previousEndpoint', async () => {
    const { h, push } = await subscribed();
    const before = h.browserSub.value!.endpoint;
    h.browserSub.value = fakeSub('https://fcm.googleapis.com/fcm/send/rotated', KEY_A);
    expect(await push.start('u1')).toBe('subscribed');
    expect(h.upserts.at(-1)).toMatchObject({
      endpoint: 'https://fcm.googleapis.com/fcm/send/rotated',
      previousEndpoint: before,
    });
    expect(h.state.value!.endpoint).toBe('https://fcm.googleapis.com/fcm/send/rotated');
  });

  it('re-PUTs once a day', async () => {
    const { h } = await subscribed(10 * DAY);
    const later = { ...h.deps, now: () => 11 * DAY + 1 };
    expect(await createWebPush(later).start('u1')).toBe('subscribed');
    expect(h.calls).toEqual(['list', 'upsert']);
    expect(h.state.value!.registeredAt).toBe(11 * DAY + 1);
  });

  it('removed from another device: stays off and unsubscribes here', async () => {
    const { h } = await subscribed(10 * DAY);
    h.server.clear();
    const sub = h.browserSub.value!;
    const later = { ...h.deps, now: () => 12 * DAY };
    expect(await createWebPush(later).start('u1')).toBe('default');
    expect(sub.unsubscribed).toBe(true);
    expect(h.state.value).toBeNull();
    expect(h.calls).not.toContain('upsert');
  });

  it("another user's leftover registration is stopped, never resumed", async () => {
    const { h } = await subscribed();
    const sub = h.browserSub.value!;
    expect(await createWebPush(h.deps).start('u2')).toBe('default');
    expect(h.calls).toEqual([]);
    expect(sub.unsubscribed).toBe(true);
    expect(h.state.value).toBeNull();
  });
});

describe('sign-out step 2b (§6.9)', () => {
  it('deletes the server row first, then unsubscribes and forgets', async () => {
    const h = harness();
    const push = createWebPush(h.deps);
    await push.turnOn('u1', null);
    const sub = h.browserSub.value!;
    h.calls.length = 0;
    await push.signOut();
    expect(h.calls).toEqual(['remove:sub-2']);
    expect(sub.unsubscribed).toBe(true);
    expect(h.state.value).toBeNull();
    expect(push.subscriptionId).toBeNull();
  });

  it('never throws and gives up on the API after 3 s (offline)', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const push = createWebPush(h.deps);
      await push.turnOn('u1', null);
      h.deps.api.remove = () => new Promise(() => undefined);
      const done = push.signOut();
      await vi.advanceTimersByTimeAsync(3000);
      await expect(done).resolves.toBeUndefined();
      expect(h.state.value).toBeNull();
      expect(h.browserSub.value!.unsubscribed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a no-op on the API when alerts were never on here', async () => {
    const h = harness();
    await createWebPush(h.deps).signOut();
    expect(h.calls).toEqual([]);
  });
});
