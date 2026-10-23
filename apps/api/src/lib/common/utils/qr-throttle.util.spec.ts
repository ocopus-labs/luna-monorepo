import type { ExecutionContext } from '@nestjs/common';
import {
  ANONYMOUS_BURST_FACTOR,
  GUEST_THROTTLE,
  QR_PLACE_HOURLY_LIMIT_DEFAULT,
  guestBurstLimit,
  guestDeviceId,
  guestDeviceTracker,
  GUEST_POLL_THROTTLE,
  GUEST_QUOTE_THROTTLE,
  GUEST_READ_THROTTLE,
  ORDER_TRACKER_THROTTLE,
  TOKEN_TRACKER_THROTTLE,
  guestStoreTracker,
  qrPlaceHourlyLimit,
} from './qr-throttle.util';

describe('qrPlaceHourlyLimit (QA P0-2)', () => {
  it('defaults to 400 an hour per IP', () => {
    expect(QR_PLACE_HOURLY_LIMIT_DEFAULT).toBe(400);
    expect(qrPlaceHourlyLimit({})).toBe(400);
  });

  it('honours a higher QR_PLACE_HOURLY_LIMIT outside production', () => {
    expect(
      qrPlaceHourlyLimit({
        NODE_ENV: 'development',
        QR_PLACE_HOURLY_LIMIT: '5000',
      }),
    ).toBe(5000);
  });

  it('never lowers the ceiling below the default', () => {
    expect(
      qrPlaceHourlyLimit({ NODE_ENV: 'test', QR_PLACE_HOURLY_LIMIT: '50' }),
    ).toBe(400);
  });

  it('ignores it in production', () => {
    expect(
      qrPlaceHourlyLimit({
        NODE_ENV: 'production',
        QR_PLACE_HOURLY_LIMIT: '5000',
      }),
    ).toBe(400);
  });

  it.each(['', 'abc', '0', '-3', '2.5'])('falls back to 400 for %p', (v) => {
    expect(
      qrPlaceHourlyLimit({ NODE_ENV: 'development', QR_PLACE_HOURLY_LIMIT: v }),
    ).toBe(400);
  });
});

describe('GUEST_THROTTLE', () => {
  it('sizes the per-IP ceilings for a busy restaurant on one address', () => {
    // More than the old 5 a minute / 20 an hour by an order of magnitude.
    expect(GUEST_THROTTLE.placePerMinute.limit).toBeGreaterThanOrEqual(60);
    expect(QR_PLACE_HOURLY_LIMIT_DEFAULT).toBeGreaterThanOrEqual(300);
    // A single device still can't fire orders back to back.
    expect(GUEST_THROTTLE.placeBurst).toEqual({ ttl: 10_000, limit: 3 });
  });
});

describe('guestDeviceId', () => {
  const id = 'abcdefghijklmnop1234';
  it('prefers the cookie, then the header', () => {
    expect(
      guestDeviceId({
        cookies: { qr_did: id },
        headers: { 'x-device-id': 'zzzzzzzzzzzzzzzzzzzz' },
      }),
    ).toBe(id);
    expect(guestDeviceId({ headers: { 'x-device-id': id } })).toBe(id);
    expect(guestDeviceId({ headers: { 'x-device-id': [id] } })).toBe(id);
  });

  it('ignores malformed ids and never mints one', () => {
    expect(guestDeviceId({ cookies: { qr_did: 'short' } })).toBeNull();
    expect(guestDeviceId({ headers: { 'x-device-id': 'a b c' } })).toBeNull();
    expect(guestDeviceId({})).toBeNull();
  });
});

describe('guestDeviceTracker', () => {
  const tracker = guestDeviceTracker('slug');
  const req = (over: Record<string, unknown> = {}) => ({
    ip: '203.0.113.9',
    headers: {},
    params: { slug: 'Spice-Route' },
    ...over,
  });

  it('gives two guests on one IP their own buckets', async () => {
    const a = await tracker(
      req({ headers: { 'x-device-id': 'aaaaaaaaaaaaaaaaaaaa' } }),
    );
    const b = await tracker(
      req({ headers: { 'x-device-id': 'bbbbbbbbbbbbbbbbbbbb' } }),
    );
    expect(a).toBe('203.0.113.9|slug:spice-route|guest:aaaaaaaaaaaaaaaaaaaa');
    expect(b).not.toBe(a);
  });

  it('falls back to IP + store without a device id', async () => {
    expect(await tracker(req())).toBe('203.0.113.9|slug:spice-route');
  });

  it('keys the IP too, so a copied id elsewhere is another bucket', async () => {
    const here = await tracker(
      req({ cookies: { qr_did: 'cccccccccccccccccccc' } }),
    );
    const there = await tracker(
      req({ ip: '198.51.100.4', cookies: { qr_did: 'cccccccccccccccccccc' } }),
    );
    expect(here).not.toBe(there);
  });
});

describe('guestStoreTracker (QA-7)', () => {
  const tracker = guestStoreTracker('slug');

  it('keys IP + store only, so every guest of a store on one IP shares it', async () => {
    const a = await tracker({
      ip: '203.0.113.9',
      headers: { 'x-device-id': 'aaaaaaaaaaaaaaaaaaaa' },
      params: { slug: 'Spice-Route' },
    });
    const b = await tracker({
      ip: '203.0.113.9',
      headers: { 'x-device-id': 'bbbbbbbbbbbbbbbbbbbb' },
      params: { slug: 'spice-route' },
    });
    expect(a).toBe('203.0.113.9|slug:spice-route');
    expect(b).toBe(a);
  });

  it('gives another store on the same IP its own bucket', async () => {
    const a = await tracker({ ip: '203.0.113.9', params: { slug: 'a' } });
    const b = await tracker({ ip: '203.0.113.9', params: { slug: 'b' } });
    expect(a).not.toBe(b);
  });

  it('bounds the param and marks a missing one', async () => {
    expect(
      await tracker({ ip: '203.0.113.9', params: { slug: 'x'.repeat(500) } }),
    ).toBe(`203.0.113.9|slug:${'x'.repeat(120)}`);
    expect(await tracker({ ip: '203.0.113.9' })).toBe('203.0.113.9|slug:-');
  });

  it('falls back to the socket address, then "unresolved"', async () => {
    expect(
      await tracker({ socket: { remoteAddress: '198.51.100.4' }, params: {} }),
    ).toBe('198.51.100.4|slug:-');
    expect(await tracker({ params: { slug: 's' } })).toBe('unresolved|slug:s');
  });
});

describe('guest tracker keys cannot be forged through the slug (QA-7)', () => {
  it('encodes a "|" so a slug never impersonates a neighbour device bucket', async () => {
    const forged = await guestDeviceTracker('slug')({
      ip: '203.0.113.9',
      params: { slug: 'a|guest:aaaaaaaaaaaaaaaaaaaa' },
    });
    const real = await guestDeviceTracker('slug')({
      ip: '203.0.113.9',
      headers: { 'x-device-id': 'aaaaaaaaaaaaaaaaaaaa' },
      params: { slug: 'a' },
    });
    expect(forged).not.toBe(real);
    expect(forged).toBe('203.0.113.9|slug:a%7Cguest%3Aaaaaaaaaaaaaaaaaaaaa');
  });
});

describe('guestBurstLimit (QA-7)', () => {
  const ctx = (req: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({ getRequest: () => req }),
    }) as unknown as ExecutionContext;

  it('gives a named device the burst, a device-less request the shared multiple', () => {
    const limit = guestBurstLimit(5);
    expect(
      limit(ctx({ headers: { 'x-device-id': 'aaaaaaaaaaaaaaaaaaaa' } })),
    ).toBe(5);
    expect(limit(ctx({ cookies: { qr_did: 'cccccccccccccccccccc' } }))).toBe(5);
    expect(limit(ctx({ headers: {} }))).toBe(5 * ANONYMOUS_BURST_FACTOR);
    expect(limit(ctx({ headers: { 'x-device-id': 'short' } }))).toBe(
      5 * ANONYMOUS_BURST_FACTOR,
    );
  });
});

describe('guest throttle tiers (QA-7)', () => {
  it('reads: device burst, per IP + store, then the IP alone', async () => {
    const t = GUEST_READ_THROTTLE;
    expect(t.short.ttl).toBe(2_000);
    expect(t.medium).toMatchObject({ ttl: 60_000, limit: 600 });
    expect(t.long).toEqual({ ttl: 60_000, limit: 1_800 });
    const req = {
      ip: '203.0.113.9',
      headers: { 'x-device-id': 'aaaaaaaaaaaaaaaaaaaa' },
      params: { slug: 'S' },
    };
    expect(await t.short.getTracker(req)).toBe(
      '203.0.113.9|slug:s|guest:aaaaaaaaaaaaaaaaaaaa',
    );
    expect(await t.medium.getTracker(req)).toBe('203.0.113.9|slug:s');
  });

  it('the per-store ceiling sits under the per-IP one, above 20 devices at a burst a second', () => {
    expect(GUEST_THROTTLE.readPerIp.limit).toBeGreaterThan(
      GUEST_THROTTLE.readPerStore.limit,
    );
    expect(GUEST_THROTTLE.readPerStore.limit).toBeGreaterThanOrEqual(20 * 30);
  });

  it('quotes and polls keep the read ceilings with their own bursts', () => {
    for (const t of [GUEST_QUOTE_THROTTLE, GUEST_POLL_THROTTLE]) {
      expect(t.medium).toBe(GUEST_READ_THROTTLE.medium);
      expect(t.long).toBe(GUEST_READ_THROTTLE.long);
    }
    const named = {
      switchToHttp: () => ({
        getRequest: () => ({ headers: { 'x-device-id': 'a'.repeat(20) } }),
      }),
    } as unknown as ExecutionContext;
    expect(GUEST_QUOTE_THROTTLE.short.limit(named)).toBe(6);
    expect(GUEST_POLL_THROTTLE.short.limit(named)).toBe(10);
    expect(GUEST_READ_THROTTLE.short.limit(named)).toBe(5);
  });

  it('trackers: per IP + token, then per IP over 10 s and a minute', async () => {
    for (const [t, param] of [
      [TOKEN_TRACKER_THROTTLE, 'token'],
      [ORDER_TRACKER_THROTTLE, 'trackingToken'],
    ] as const) {
      expect(t.short).toMatchObject({ ttl: 2_000, limit: 3 });
      expect(t.medium).toEqual({ ttl: 10_000, limit: 300 });
      expect(t.long).toEqual({ ttl: 60_000, limit: 1_200 });
      expect(
        await t.short.getTracker({
          ip: '203.0.113.9',
          params: { [param]: 'AbC' },
        }),
      ).toBe(`203.0.113.9|${param}:abc`);
    }
  });
});
