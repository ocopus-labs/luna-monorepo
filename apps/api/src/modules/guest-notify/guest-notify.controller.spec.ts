/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-call -- decorator metadata reads */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/customer-auth', () => ({
  OptionalCustomerAuthGuard: class OptionalCustomerAuthGuard {},
}));

import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CustomerAuthGuard } from 'src/lib/common/guards/customer-auth.guard';
import { OptionalCustomerAuthGuard } from 'src/modules/customer-auth';
import {
  GuestNotifyPrefsController,
  GuestPushController,
} from './guest-notify.controller';

/**
 * CX10 guest push routes: per guest device + IP on the short tier with a
 * per-IP ceiling, the right customer guards, and a static check that no
 * logger call in the module mentions the push endpoint.
 */

type Tracker = (req: unknown) => Promise<string>;
const meta = (handler: object, k: string): unknown =>
  Reflect.getMetadata(k, handler);
const DEVICE = 'd'.repeat(20);

describe('GuestPushController throttles', () => {
  it('subscribe: short 5 / 60 s per IP + device, medium 120 / 60 s per IP', async () => {
    const h = GuestPushController.prototype.subscribe;
    expect(meta(h, 'THROTTLER:LIMITshort')).toBe(5);
    expect(meta(h, 'THROTTLER:TTLshort')).toBe(60000);
    expect(meta(h, 'THROTTLER:LIMITmedium')).toBe(120);
    expect(meta(h, 'THROTTLER:TTLmedium')).toBe(60000);
    expect(meta(h, 'THROTTLER:TRACKERmedium')).toBeUndefined();
    const tracker = meta(h, 'THROTTLER:TRACKERshort') as Tracker;
    await expect(
      tracker({
        ip: '1.2.3.4',
        params: {},
        headers: { 'x-device-id': DEVICE },
      }),
    ).resolves.toBe(`1.2.3.4|id:-|guest:${DEVICE}`);
    // two guests on one Wi-Fi get separate short buckets
    await expect(
      tracker({
        ip: '1.2.3.4',
        params: {},
        headers: { 'x-device-id': 'e'.repeat(20) },
      }),
    ).resolves.not.toBe(`1.2.3.4|id:-|guest:${DEVICE}`);
  });

  it('remove: short 10 / 60 s keyed on the :id + device, medium 120 / 60 s', async () => {
    const h = GuestPushController.prototype.remove;
    expect(meta(h, 'THROTTLER:LIMITshort')).toBe(10);
    expect(meta(h, 'THROTTLER:TTLshort')).toBe(60000);
    expect(meta(h, 'THROTTLER:LIMITmedium')).toBe(120);
    const tracker = meta(h, 'THROTTLER:TRACKERshort') as Tracker;
    await expect(
      tracker({
        ip: '1.2.3.4',
        params: { id: 'SUB-1' },
        headers: { 'x-device-id': DEVICE },
      }),
    ).resolves.toBe(`1.2.3.4|id:sub-1|guest:${DEVICE}`);
  });

  it('unsubscribe is throttled', () => {
    expect(
      meta(GuestPushController.prototype.unsubscribe, 'THROTTLER:LIMITshort'),
    ).toBe(10);
  });

  it('subscribe and remove read the optional customer session', () => {
    for (const h of [
      GuestPushController.prototype.subscribe,
      GuestPushController.prototype.remove,
    ]) {
      expect(meta(h, GUARDS_METADATA)).toEqual([OptionalCustomerAuthGuard]);
    }
  });

  it('the account controller requires a customer session', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, GuestNotifyPrefsController),
    ).toEqual([CustomerAuthGuard]);
  });

  it('subscribe passes only the session account id, never a body-supplied one', async () => {
    const push = {
      subscribe: jest.fn().mockResolvedValue({ id: 's', scope: 'order' }),
    };
    const ctrl = new GuestPushController(push as any, {} as any);
    await ctrl.subscribe(
      {
        endpoint: 'e',
        keys: { p256dh: 'p', auth: 'a' },
        endCustomerId: 'forged',
      } as any,
      {},
    );
    expect(push.subscribe.mock.calls[0][1]).toEqual({ endCustomerId: null });
    await ctrl.subscribe(
      { endpoint: 'e', keys: { p256dh: 'p', auth: 'a' } },
      { endCustomer: { id: 'ec-1' } },
    );
    expect(push.subscribe.mock.calls[1][1]).toEqual({ endCustomerId: 'ec-1' });
  });
});

describe('static: the push endpoint is never logged', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'),
  );

  it('finds the module sources', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'guest-push.service.ts',
        'guest-notify.service.ts',
      ]),
    );
  });

  it.each(files)('%s: no this.logger.*( call references `endpoint`', (file) => {
    const src = readFileSync(join(dir, file), 'utf8');
    // each logger call up to the end of its statement (handles multi-line args)
    const calls = src.match(/this\.logger\.\w+\(([\s\S]*?)\);/g) ?? [];
    const offenders = calls.filter((c) => /endpoint/i.test(c));
    expect(offenders).toEqual([]);
  });
});
