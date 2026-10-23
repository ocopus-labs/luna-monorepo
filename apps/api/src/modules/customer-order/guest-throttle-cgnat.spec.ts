/* eslint-disable @typescript-eslint/unbound-method -- decorator metadata reads on prototype methods */
/**
 * QA-7 (qa-audit-2 P1-5): guests behind one address (a restaurant Wi-Fi, a
 * carrier NAT) are throttled per guest device, with per-IP ceilings scoped
 * per store and a higher one across every store. Runs the real global
 * throttler guard (in-memory storage, the app's three global tiers) over the
 * real controller decorators, on a fake clock.
 */
// The services are never called: only the controllers' decorators matter.
jest.mock('./online-order.service', () => ({
  OnlineOrderService: class OnlineOrderService {},
}));
jest.mock('./guest-storefront.service', () => ({
  GuestStorefrontService: class GuestStorefrontService {},
}));
jest.mock('../online-booking/online-booking.service', () => ({
  OnlineBookingService: class OnlineBookingService {},
}));

import 'reflect-metadata';
import { HttpException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { CodedThrottlerGuard } from 'src/lib/common/guards/coded-throttler.guard';
import { GUEST_THROTTLE } from 'src/lib/common/utils/qr-throttle.util';
import { OnlineOrderController } from './online-order.controller';
import { GuestStorefrontController } from './guest-storefront.controller';
import { OnlineBookingPublicController } from '../online-booking/online-booking.controller';

/** The global tiers, as in `app.module.ts`. */
const GLOBAL_TIERS = [
  { name: 'short', ttl: 1000, limit: 15 },
  { name: 'medium', ttl: 10000, limit: 100 },
  { name: 'long', ttl: 60000, limit: 300 },
];

type Route = { cls: object; handler: (...a: never[]) => unknown };
const route = (cls: { prototype: object }, name: string): Route => ({
  cls,
  handler: (cls.prototype as Record<string, Route['handler']>)[name],
});

const DELIVERY_CHECK = route(OnlineOrderController, 'checkDelivery');
const QUOTE = route(OnlineOrderController, 'quote');
const MENU = route(OnlineOrderController, 'getOnlineMenu');
const SLOTS = route(OnlineBookingPublicController, 'slots');
const HOME = route(GuestStorefrontController, 'home');

const IP = '203.0.113.7';
const device = (i: number | string) =>
  `qa7-device-${String(i).padStart(8, '0')}`;

let guard: CodedThrottlerGuard;

beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-10-23T12:00:00Z') });
  guard = new CodedThrottlerGuard(
    { throttlers: GLOBAL_TIERS },
    new ThrottlerStorageService(),
    new Reflector(),
  );
  await guard.onModuleInit();
});

afterEach(() => {
  jest.useRealTimers();
});

/** One request through the guard: 200 if it passes, else the error status. */
async function call(
  r: Route,
  opts: { slug?: string; deviceId?: string | null; ip?: string } = {},
): Promise<number> {
  const ip = opts.ip ?? IP;
  const headers: Record<string, string> = {};
  if (opts.deviceId) headers['x-device-id'] = opts.deviceId;
  const req = {
    ip,
    socket: { remoteAddress: ip },
    headers,
    params: { slug: opts.slug ?? 'spice-route' },
  };
  const res = { setHeader: () => undefined, header: () => undefined };
  const context = {
    getType: () => 'http',
    getHandler: () => r.handler,
    getClass: () => r.cls,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  try {
    await guard.canActivate(context);
    return 200;
  } catch (e) {
    if (e instanceof HttpException) return e.getStatus();
    throw e;
  }
}

function tally(statuses: number[]): Record<number, number> {
  return statuses.reduce<Record<number, number>>(
    (m, s) => ((m[s] = (m[s] ?? 0) + 1), m),
    {},
  );
}

describe('QA-7: 20 guests on one IP (shared Wi-Fi / carrier NAT)', () => {
  it('delivery check, quote and slots at realistic rates for two minutes: all succeed', async () => {
    const statuses: number[] = [];
    // Every 2 s for 120 s: each device checks its pin (every 4 s, i.e. while
    // dragging the map), prices its cart (every 6 s) and looks at booking
    // slots (every 10 s). 20 devices, interleaved within each tick.
    for (let t = 0; t < 120_000; t += 2_000) {
      for (let d = 0; d < 20; d++) {
        const deviceId = device(d);
        if (t % 4_000 === 0)
          statuses.push(await call(DELIVERY_CHECK, { deviceId }));
        if (t % 6_000 === 0) statuses.push(await call(QUOTE, { deviceId }));
        if (t % 10_000 === 0) statuses.push(await call(SLOTS, { deviceId }));
      }
      jest.advanceTimersByTime(2_000);
    }
    expect(tally(statuses)).toEqual({ 200: statuses.length });
    expect(statuses.length).toBeGreaterThan(1_200);
  });

  it('all 20 drag the map at once (a burst of 5 checks each inside 2 s): all succeed', async () => {
    const statuses: number[] = [];
    for (let k = 0; k < 5; k++) {
      for (let d = 0; d < 20; d++) {
        statuses.push(await call(DELIVERY_CHECK, { deviceId: device(d) }));
      }
      jest.advanceTimersByTime(300);
    }
    expect(tally(statuses)).toEqual({ 200: 100 });
  });

  it('the old audit burst: 40 checks from 8 devices back to back all succeed', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      statuses.push(await call(DELIVERY_CHECK, { deviceId: device(i % 8) }));
      jest.advanceTimersByTime(50);
    }
    expect(tally(statuses)).toEqual({ 200: 40 });
  });

  it('20 server-rendered first paints (no device id) at once all succeed', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) {
      statuses.push(await call(HOME, { deviceId: null }));
      statuses.push(await call(MENU, { deviceId: null }));
    }
    expect(tally(statuses)).toEqual({ 200: 40 });
  });
});

describe('QA-7: abuse is still limited', () => {
  it('one device hammering delivery check gets 429 after its burst', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      statuses.push(await call(DELIVERY_CHECK, { deviceId: device('hammer') }));
    }
    expect(statuses.slice(0, GUEST_THROTTLE.readBurst.limit)).toEqual(
      Array(GUEST_THROTTLE.readBurst.limit).fill(200),
    );
    expect(statuses.slice(GUEST_THROTTLE.readBurst.limit)).toEqual(
      Array(10 - GUEST_THROTTLE.readBurst.limit).fill(429),
    );
    // ...while another guest on the same Wi-Fi is unaffected.
    expect(await call(DELIVERY_CHECK, { deviceId: device('neighbour') })).toBe(
      200,
    );
  });

  it('one device hammering quote and slots gets 429 too', async () => {
    const q: number[] = [];
    const s: number[] = [];
    for (let i = 0; i < 12; i++) {
      q.push(await call(QUOTE, { deviceId: device('q') }));
      s.push(await call(SLOTS, { deviceId: device('s') }));
    }
    expect(q.filter((x) => x === 429)).toHaveLength(
      12 - GUEST_THROTTLE.quoteBurst.limit,
    );
    expect(s.filter((x) => x === 429)).toHaveLength(
      12 - GUEST_THROTTLE.readBurst.limit,
    );
  });

  it('a script without a device id is limited on the shared device-less bucket', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++)
      statuses.push(await call(DELIVERY_CHECK, { deviceId: null }));
    expect(tally(statuses)).toEqual({ 200: 20, 429: 20 });
  });

  it('minting device ids against one store stops at the per-IP + store ceiling; other stores carry on', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 700; i++) {
      statuses.push(
        await call(DELIVERY_CHECK, { deviceId: device(`mint-${i}`) }),
      );
    }
    expect(tally(statuses)).toEqual({
      200: GUEST_THROTTLE.readPerStore.limit,
      429: 700 - GUEST_THROTTLE.readPerStore.limit,
    });
    // The same address, a different business: its own budget.
    expect(
      await call(DELIVERY_CHECK, { slug: 'bean-there', deviceId: device('x') }),
    ).toBe(200);
  });

  it('a flood across many stores from one IP eventually hits the per-IP ceiling', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 2_000; i++) {
      statuses.push(
        await call(DELIVERY_CHECK, {
          slug: `store-${i % 400}`,
          deviceId: device(`flood-${i}`),
        }),
      );
    }
    const t = tally(statuses);
    expect(t[200]).toBe(GUEST_THROTTLE.readPerIp.limit);
    expect(t[429]).toBe(2_000 - GUEST_THROTTLE.readPerIp.limit);
    // A different address is untouched.
    expect(
      await call(DELIVERY_CHECK, { ip: '198.51.100.9', deviceId: device('y') }),
    ).toBe(200);
  });

  it('ceilings roll over after their window', async () => {
    for (let i = 0; i < 10; i++)
      await call(DELIVERY_CHECK, { deviceId: device('w') });
    expect(await call(DELIVERY_CHECK, { deviceId: device('w') })).toBe(429);
    jest.advanceTimersByTime(GUEST_THROTTLE.readBurst.ttl + 1);
    expect(await call(DELIVERY_CHECK, { deviceId: device('w') })).toBe(200);
  });
});
