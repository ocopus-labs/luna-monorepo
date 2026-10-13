import { describe, expect, it, vi } from 'vitest';
import {
  clickTarget,
  handleNotificationClick,
  handlePush,
  handleSubscriptionChange,
  parsePushPayload,
  type PushWindow,
  type PushWorker,
} from './push-handler';
import { describePushDevice, pushSupport, subscribedWithKey, bytesToBase64Url } from './push-device';
import { handleWorkerMessage, navigablePath, onPushMessage } from './push-bridge';

// PUSH-06 (pwa-brief §6.6): the worker's push, click and subscription-change
// handlers, and the page side of their messages.

const ORIGIN = 'https://app.example.in';
const LINK = `${ORIGIN}/restaurant/spice-route/orders/pending-approval?focus=ord_1`;
const PAYLOAD = {
  web_push: 8030,
  notification: {
    title: 'QR order · Table 4',
    body: '#41 · 3 items. 2 orders waiting to accept.',
    navigate: LINK,
    tag: 'qr-waiting:biz_1',
    lang: 'en',
    silent: false,
    app_badge: '2',
  },
  ocopus: { v: 1, event: 'qr_waiting', businessId: 'biz_1', orderId: 'ord_1', sentAt: 1760000000000 },
};

function win(url: string, focused = false, visible = true): PushWindow & { messages: unknown[] } {
  const w = {
    url,
    focused,
    visibilityState: visible ? 'visible' : 'hidden',
    messages: [] as unknown[],
    postMessage: (m: unknown) => void w.messages.push(m),
    focus: vi.fn(async () => undefined),
    navigate: vi.fn(async () => undefined),
  };
  return w;
}

function worker(windows: PushWindow[], answer = true) {
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const w: PushWorker & { shown: typeof shown; badge: number | null } = {
    origin: ORIGIN,
    appName: 'Luna',
    shown,
    badge: null,
    windows: async () => windows,
    showNotification: async (title, options) => void shown.push({ title, options }),
    openWindow: vi.fn(async () => undefined),
    setAppBadge: async (n) => void (w.badge = n),
    clearAppBadge: async () => void (w.badge = 0),
    askToNavigate: vi.fn(async () => answer),
  };
  return w;
}

describe('push', () => {
  it('shows the server copy with the deep link, tag and badge', async () => {
    const sw = worker([]);
    await handlePush(sw, PAYLOAD);
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0]!.title).toBe('QR order · Table 4');
    expect(sw.shown[0]!.options).toMatchObject({
      body: '#41 · 3 items. 2 orders waiting to accept.',
      tag: 'qr-waiting:biz_1',
      renotify: true,
      silent: false,
      data: { url: LINK, event: 'qr_waiting', orderId: 'ord_1', businessId: 'biz_1' },
    });
    expect(sw.badge).toBe(2);
  });

  it('a malformed payload still shows a generic alert', async () => {
    for (const raw of [null, 'text', { notification: { body: 'no title' } }]) {
      const sw = worker([]);
      await handlePush(sw, raw);
      expect(sw.shown[0]).toMatchObject({
        title: 'New alert',
        options: { body: 'Open Luna.', data: { url: `${ORIGIN}/launch` } },
      });
    }
  });

  it("silent, plus a message to the page, when the business's page is focused", async () => {
    const page = win(`${ORIGIN}/restaurant/spice-route/pos`, true);
    const sw = worker([page]);
    await handlePush(sw, PAYLOAD);
    expect(sw.shown[0]!.options.silent).toBe(true);
    expect(page.messages).toEqual([
      { type: 'push', v: 1, event: 'qr_waiting', businessId: 'biz_1', orderId: 'ord_1', sentAt: 1760000000000 },
    ]);
  });

  it('not "in app" for another business, a background tab or the account area', async () => {
    for (const page of [
      win(`${ORIGIN}/restaurant/other-place/pos`, true),
      win(`${ORIGIN}/restaurant/spice-route/pos`, false),
      win(`${ORIGIN}/dashboard/notifications`, true),
    ]) {
      const sw = worker([page]);
      await handlePush(sw, PAYLOAD);
      expect(sw.shown[0]!.options.silent).toBe(false);
      expect(page.messages).toEqual([]);
    }
  });

  it('refuses a deep link to another origin', () => {
    expect(clickTarget('https://evil.example/x', ORIGIN)).toBe(`${ORIGIN}/launch`);
    expect(clickTarget('javascript:alert(1)', ORIGIN)).toBe(`${ORIGIN}/launch`);
    expect(clickTarget('//evil.example/x', ORIGIN)).toBe(`${ORIGIN}/launch`);
    expect(clickTarget('/restaurant/a/orders/1', ORIGIN)).toBe(`${ORIGIN}/restaurant/a/orders/1`);
    const parsed = parsePushPayload(
      { ...PAYLOAD, notification: { ...PAYLOAD.notification, navigate: 'https://evil.example' } },
      'Luna',
      ORIGIN,
    );
    expect(parsed.options.data.url).toBe(`${ORIGIN}/launch`);
  });
});

describe('notificationclick', () => {
  it('asks an open window of the business to goto() the link', async () => {
    const other = win(`${ORIGIN}/dashboard`);
    const page = win(`${ORIGIN}/restaurant/spice-route/pos`);
    const sw = worker([other, page]);
    await handleNotificationClick(sw, { url: LINK });
    expect(page.focus).toHaveBeenCalled();
    expect(sw.askToNavigate).toHaveBeenCalledWith(page, LINK, 1000);
    expect(page.navigate).not.toHaveBeenCalled();
  });

  it('navigates the window itself when the page does not answer in time', async () => {
    const page = win(`${ORIGIN}/dashboard`);
    const sw = worker([page], false);
    await handleNotificationClick(sw, { url: LINK });
    expect(page.navigate).toHaveBeenCalledWith(LINK);
  });

  it('opens a window when none is open; off-origin links open /launch', async () => {
    const sw = worker([]);
    await handleNotificationClick(sw, { url: 'https://evil.example/' });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/launch`);
  });

  it('a refused focus() (no user activation) still navigates', async () => {
    const page = win(`${ORIGIN}/restaurant/spice-route/pos`);
    page.focus = vi.fn(async () => {
      throw new Error('InvalidAccessError');
    });
    const sw = worker([page]);
    await handleNotificationClick(sw, { url: LINK });
    expect(sw.askToNavigate).toHaveBeenCalled();
  });
});

describe('pushsubscriptionchange', () => {
  const oldSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/old',
    options: { applicationServerKey: new Uint8Array(65).fill(4).buffer },
    toJSON: () => ({}),
  };
  const newSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/new',
    toJSON: () => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/new',
      expirationTime: null,
      keys: { p256dh: 'p'.repeat(87), auth: 'auth-1234567890ab' },
    }),
  };
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0';

  it('an open page re-registers with its full device details', async () => {
    const page = win(`${ORIGIN}/dashboard`);
    const put = vi.fn(async () => true);
    const result = await handleSubscriptionChange(
      { windows: async () => [page], subscribe: vi.fn(), put, userAgent: UA },
      oldSub,
      newSub,
    );
    expect(result).toBe('page');
    expect(page.messages).toEqual([
      { type: 'push-subscription-change', previousEndpoint: oldSub.endpoint },
    ]);
    expect(put).not.toHaveBeenCalled();
  });

  it('with no page, the worker resubscribes and PUTs with previousEndpoint', async () => {
    const put = vi.fn(async () => true);
    const subscribe = vi.fn(async () => newSub);
    const result = await handleSubscriptionChange(
      { windows: async () => [], subscribe, put, userAgent: UA },
      oldSub,
      null,
    );
    expect(result).toBe('worker');
    expect(subscribe).toHaveBeenCalledWith(oldSub.options.applicationServerKey);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'webpush',
        endpoint: newSub.endpoint,
        previousEndpoint: oldSub.endpoint,
        browser: 'firefox',
        platform: 'windows',
        deviceLabel: 'Windows · Firefox',
      }),
    );
  });

  it('a failed PUT is left for the next app start', async () => {
    const result = await handleSubscriptionChange(
      { windows: async () => [], subscribe: vi.fn(), put: async () => false, userAgent: UA },
      oldSub,
      newSub,
    );
    expect(result).toBe('failed');
  });
});

describe('page bridge', () => {
  it('navigate: answers ok and goto()s a same-origin path; refuses others', () => {
    const navigate = vi.fn(async () => undefined);
    const port = { postMessage: vi.fn() } as unknown as MessagePort;
    handleWorkerMessage({ type: 'navigate', url: LINK }, port, ORIGIN, { navigate, resubscribe: vi.fn() });
    expect(port.postMessage).toHaveBeenCalledWith({ ok: true });
    expect(navigate).toHaveBeenCalledWith('/restaurant/spice-route/orders/pending-approval?focus=ord_1');
    const refused = { postMessage: vi.fn() } as unknown as MessagePort;
    handleWorkerMessage({ type: 'navigate', url: 'https://evil.example/' }, refused, ORIGIN, {
      navigate,
      resubscribe: vi.fn(),
    });
    expect(refused.postMessage).toHaveBeenCalledWith({ ok: false });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigablePath('//evil.example/x', ORIGIN)).toBeNull();
  });

  it('push: handed to listeners; subscription change: resubscribe', () => {
    const seen: unknown[] = [];
    const off = onPushMessage((m) => seen.push(m));
    const resubscribe = vi.fn();
    handleWorkerMessage({ type: 'push', event: 'qr_waiting', orderId: 'o1' }, undefined, ORIGIN, {
      navigate: vi.fn(),
      resubscribe,
    });
    handleWorkerMessage({ type: 'push-subscription-change' }, undefined, ORIGIN, {
      navigate: vi.fn(),
      resubscribe,
    });
    off();
    expect(seen).toEqual([{ type: 'push', event: 'qr_waiting', orderId: 'o1' }]);
    expect(resubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('device and support helpers', () => {
  it('labels devices like "Pixel 8 · Chrome" and "iPhone · Home Screen app"', () => {
    expect(
      describePushDevice({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
        model: 'Pixel 8',
      }),
    ).toMatchObject({ label: 'Pixel 8 · Chrome', platform: 'android', browser: 'chrome' });
    expect(
      describePushDevice({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1',
        standalone: true,
      }),
    ).toMatchObject({ label: 'iPhone · Home Screen app', platform: 'ios', browser: 'safari' });
    expect(
      describePushDevice({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      }).label,
    ).toBe('Windows · Edge');
  });

  it('iPadOS with a Mac user agent is an iPad', () => {
    expect(
      describePushDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15',
        maxTouchPoints: 5,
      }).platform,
    ).toBe('ipados');
  });

  it('support: hidden, iOS install, unsupported, supported', () => {
    const base = {
      configured: true,
      pushApi: true,
      workerActive: true,
      installPlatform: 'android' as const,
      installed: false,
    };
    expect(pushSupport({ ...base, configured: false })).toBe('hidden');
    expect(pushSupport({ ...base, installPlatform: 'ios-other', pushApi: false })).toBe('ios-install');
    expect(pushSupport({ ...base, workerActive: false })).toBe('unsupported');
    expect(pushSupport(base)).toBe('supported');
  });

  it('compares the subscription key with the VAPID key', () => {
    const key = new Uint8Array(65).fill(9);
    expect(subscribedWithKey(key.buffer, bytesToBase64Url(key))).toBe(true);
    expect(subscribedWithKey(key.buffer, bytesToBase64Url(new Uint8Array(65).fill(1)))).toBe(false);
    expect(subscribedWithKey(null, 'anything')).toBe(true);
  });
});
