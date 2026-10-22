import { describe, expect, it, vi } from 'vitest';
import {
  createCustomerClient,
  guestPushLocal,
  guestPushScopeKey,
  removeGuestPush,
  removeMyPushDevice,
  subscribeGuestPush,
  trackerReviewBody,
  updateMyNotifications,
  vapidKeyBytes,
  withGuestNotifySwitch,
  type GuestNotifyPrefsInput,
  type StorageAreas,
} from '../src';

/** CX10: guest notifications (consumer-pages-plan v2 §10). */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(fetch: (req: Request) => Promise<Response>) {
  return createCustomerClient({
    baseUrl: 'https://guest.test',
    fetch: fetch as unknown as typeof globalThis.fetch,
    onUnauthorized: () => undefined,
  });
}

function memoryAreas(): StorageAreas {
  const make = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
      clear: () => m.clear(),
    } as unknown as Storage;
  };
  return { local: make(), session: make() };
}

const allOn: GuestNotifyPrefsInput = {
  orders: { email: true, push: true, sms: true },
  bookings: { email: true, push: true, sms: true },
  reviewReplies: { email: true, push: true },
};

describe('guest push API', () => {
  it('subscribes with the token, the browser keys and a clipped label', async () => {
    const fetch = vi.fn(async (req: Request) => {
      expect(req.method).toBe('POST');
      expect(new URL(req.url).pathname).toBe('/api/v1/public/push/subscribe');
      const body = (await req.json()) as Record<string, unknown>;
      expect(body).toEqual({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: { p256dh: 'p', auth: 'a' },
        trackingToken: 'tok-123',
        deviceLabel: 'x'.repeat(60),
        locale: 'hi',
      });
      return json(200, { id: 'sub-1', scope: 'order' });
    });
    const out = await subscribeGuestPush(client(fetch), {
      subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } },
      trackingToken: 'tok-123',
      deviceLabel: 'x'.repeat(80),
      locale: 'hi',
    });
    expect(out).toEqual({ id: 'sub-1', scope: 'order' });
  });

  it('turning off sends the token as proof; an already-gone row (404) counts as done', async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (req: Request) => {
      urls.push(req.url);
      return json(404, { statusCode: 404, code: 'GUEST_PUSH_NOT_FOUND', message: 'gone' });
    });
    await expect(removeGuestPush(client(fetch), 'sub-1', 'tok-123')).resolves.toBeUndefined();
    expect(urls[0]).toBe('https://guest.test/api/v1/public/push/sub-1?trackingToken=tok-123');
    await expect(removeMyPushDevice(client(fetch), 'sub-2')).resolves.toBeUndefined();
  });

  it('other failures are thrown, not swallowed', async () => {
    const fetch = vi.fn(async () => json(500, { statusCode: 500, message: 'x' }));
    await expect(removeGuestPush(client(fetch), 'sub-1')).rejects.toBeTruthy();
  });

  it('saves the whole switch set', async () => {
    const fetch = vi.fn(async (req: Request) => {
      expect(req.method).toBe('PUT');
      const body = (await req.json()) as { prefs: GuestNotifyPrefsInput };
      expect(body.prefs.orders.email).toBe(false);
      return json(200, { prefs: body.prefs, email: { available: true, address: 'a•••@x.in' }, push: { available: true }, devices: [] });
    });
    const saved = await updateMyNotifications(client(fetch), withGuestNotifySwitch(allOn, 'orders', 'email', false));
    expect(saved.prefs.orders.email).toBe(false);
  });
});

describe('withGuestNotifySwitch', () => {
  it('flips one switch and leaves the rest', () => {
    const next = withGuestNotifySwitch(allOn, 'bookings', 'sms', false);
    expect(next.bookings.sms).toBe(false);
    expect(next.orders.sms).toBe(true);
    expect(allOn.bookings.sms).toBe(true);
  });

  it('ignores a channel the type doesn’t use (review replies are never texted)', () => {
    expect(withGuestNotifySwitch(allOn, 'reviewReplies', 'sms', true)).toBe(allOn);
  });
});

describe('this browser’s guest push state', () => {
  it('keys an order by the token’s first characters only, never the whole token', () => {
    expect(guestPushScopeKey('abcdefghijklmnopqrstuvwxyz')).toBe('order:abcdefghij');
    expect(guestPushScopeKey(null)).toBe('account');
    const areas = memoryAreas();
    const local = guestPushLocal(areas, guestPushScopeKey('abcdefghijklmnopqrstuvwxyz'));
    local.write({ id: 'sub-1', scope: 'order' });
    expect(local.read()).toEqual({ id: 'sub-1', scope: 'order' });
    const stored = JSON.stringify([...Array(areas.local!.length)].map((_, i) => areas.local!.key(i)));
    expect(stored).not.toContain('klmnop');
    local.clear();
    expect(local.read()).toBeNull();
  });

  it('ignores a malformed stored value', () => {
    const areas = memoryAreas();
    areas.local!.setItem('device:guest-push:account', JSON.stringify({ v: { id: 1, scope: 'x' }, at: Date.now() }));
    expect(guestPushLocal(areas, 'account').read()).toBeNull();
  });
});

describe('vapidKeyBytes', () => {
  it('decodes base64url without padding', () => {
    expect([...vapidKeyBytes('AQID_w')]).toEqual([1, 2, 3, 255]);
  });
});

describe('dish thumbs on an edit (CX10)', () => {
  it('sends a cleared thumb as null so the server deletes it', () => {
    const body = trackerReviewBody({
      rating: 4,
      visibility: 'private',
      dishes: [
        { menuItemId: 'm1', thumbs: 'up' },
        { menuItemId: 'm2', thumbs: null },
      ],
    });
    expect(body.dishes).toEqual([
      { menuItemId: 'm1', thumbs: 'up' },
      { menuItemId: 'm2', thumbs: null },
    ]);
  });
});
