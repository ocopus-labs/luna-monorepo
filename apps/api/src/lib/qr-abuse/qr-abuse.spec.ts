import { Logger } from '@nestjs/common';
import {
  QR_DEVICE_HOURLY_DEFAULT,
  QR_PHONE_HOURLY_DEFAULT,
  RedisQrCounterStore,
  businessCoordinates,
  distanceKm,
  isQrBlocked,
  isSpamReason,
  qrAbuseHash,
  qrHourlyCaps,
  qrPhoneHash,
  resolveQrDevice,
} from './index';

describe('BE-OO-27: the QR device id', () => {
  const cookie = 'cookie-aaaaaaaaaaaaaaaa';
  const header = 'header-bbbbbbbbbbbbbbbb';

  it('prefers the cookie over the header', () => {
    expect(resolveQrDevice(cookie, header)).toEqual({
      id: cookie,
      minted: false,
    });
  });

  it('falls back to the header (first value), then mints one', () => {
    expect(resolveQrDevice(undefined, [header, 'x'])).toEqual({
      id: header,
      minted: false,
    });
    const minted = resolveQrDevice(undefined, undefined);
    expect(minted.minted).toBe(true);
    expect(minted.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('ignores malformed values', () => {
    expect(resolveQrDevice('short', 'bad value with spaces!!').minted).toBe(
      true,
    );
    expect(resolveQrDevice('a'.repeat(65), header).id).toBe(header);
  });
});

describe('qrAbuseHash', () => {
  it('is stable, purpose-bound and never the raw value', () => {
    const a = qrAbuseHash('device', 'abc-123-abc-123-abc');
    expect(a).toBe(qrAbuseHash('device', 'abc-123-abc-123-abc'));
    expect(a).not.toBe(qrAbuseHash('phone', 'abc-123-abc-123-abc'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('phones hash in canonical form', () => {
    expect(qrPhoneHash('+91 98765 43210')).toBe(qrPhoneHash('+919876543210'));
    expect(qrPhoneHash('+919876543210')).not.toContain('9876543210');
  });
});

describe('qrHourlyCaps', () => {
  const base = {
    device: QR_DEVICE_HOURLY_DEFAULT,
    phone: QR_PHONE_HOURLY_DEFAULT,
  };
  it('defaults, and always the defaults in production', () => {
    expect(qrHourlyCaps({})).toEqual(base);
    expect(
      qrHourlyCaps({ NODE_ENV: 'production', QR_PLACE_HOURLY_LIMIT: '500' }),
    ).toEqual(base);
  });
  it('QR_PLACE_HOURLY_LIMIT raises them outside production (local e2e)', () => {
    expect(qrHourlyCaps({ QR_PLACE_HOURLY_LIMIT: '500' })).toEqual({
      device: 500,
      phone: 500,
    });
    // Never lowers them; junk is ignored.
    expect(qrHourlyCaps({ QR_PLACE_HOURLY_LIMIT: '1' })).toEqual(base);
    expect(qrHourlyCaps({ QR_PLACE_HOURLY_LIMIT: 'lots' })).toEqual(base);
  });
});

describe('RedisQrCounterStore', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('counts with a fixed window started on the first hit', async () => {
    const data = new Map<string, number>();
    const pexpire = jest.fn(async () => 1);
    const store = new RedisQrCounterStore({
      get: async (k) => (data.has(k) ? String(data.get(k)) : null),
      incr: async (k) => {
        data.set(k, (data.get(k) ?? 0) + 1);
        return data.get(k)!;
      },
      pexpire,
    });
    expect(await store.get('k')).toBe(0);
    expect(await store.incr('k', 1000)).toBe(1);
    expect(await store.incr('k', 1000)).toBe(2);
    expect(await store.get('k')).toBe(2);
    expect(pexpire).toHaveBeenCalledTimes(1);
    expect(pexpire).toHaveBeenCalledWith('qr:abuse:k', 1000);
  });

  it('fails open: no Redis, or a Redis error, answers null', async () => {
    expect(await new RedisQrCounterStore(null).get('k')).toBeNull();
    expect(await new RedisQrCounterStore(null).incr('k', 1)).toBeNull();
    const broken = new RedisQrCounterStore({
      get: async () => {
        throw new Error('ECONNREFUSED');
      },
      incr: async () => {
        throw new Error('ECONNREFUSED');
      },
      pexpire: async () => 0,
    });
    expect(await broken.get('k')).toBeNull();
    expect(await broken.incr('k', 1)).toBeNull();
  });
});

describe('isQrBlocked', () => {
  it('asks for a live block on either hash, scoped to the business', async () => {
    const findFirst = jest.fn(async () => ({ id: 'b-1' }));
    const now = new Date('2026-10-07T12:00:00Z');
    expect(
      await isQrBlocked(
        { qrBlock: { findFirst } } as never,
        'r-1',
        { deviceHash: 'd', phoneHash: 'p' },
        now,
      ),
    ).toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        restaurantId: 'r-1',
        expiresAt: { gt: now },
        OR: [
          { kind: 'device', valueHash: 'd' },
          { kind: 'phone', valueHash: 'p' },
        ],
      },
      select: { id: true },
    });
  });

  it('nothing to look up is not blocked', async () => {
    const findFirst = jest.fn();
    expect(
      await isQrBlocked({ qrBlock: { findFirst } } as never, 'r-1', {}),
    ).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('location helpers (hints only)', () => {
  it('distanceKm', () => {
    const blr = { lat: 12.9716, lng: 77.5946 };
    expect(distanceKm(blr, blr)).toBe(0);
    expect(distanceKm(blr, { lat: 12.9806, lng: 77.5946 })).toBeCloseTo(1.0, 1);
  });

  it('businessCoordinates reads address.coordinates and ignores junk / 0,0', () => {
    expect(
      businessCoordinates({ coordinates: { lat: 12.9, lng: 77.5 } }),
    ).toEqual({
      lat: 12.9,
      lng: 77.5,
    });
    expect(businessCoordinates({ coordinates: null })).toBeNull();
    expect(businessCoordinates({ coordinates: { lat: 0, lng: 0 } })).toBeNull();
    expect(businessCoordinates(null)).toBeNull();
  });
});

it('isSpamReason', () => {
  expect(isSpamReason('spam')).toBe(true);
  expect(isSpamReason(' Spam ')).toBe(true);
  expect(isSpamReason('Out of stock')).toBe(false);
  expect(isSpamReason(undefined)).toBe(false);
});
