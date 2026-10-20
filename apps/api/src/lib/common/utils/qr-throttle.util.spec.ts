import {
  GUEST_THROTTLE,
  QR_PLACE_HOURLY_LIMIT_DEFAULT,
  guestDeviceId,
  guestDeviceTracker,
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
