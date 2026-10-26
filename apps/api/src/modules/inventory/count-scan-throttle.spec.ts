// RX-12: scans are throttled per user + business, not per shop IP (every
// scanner in a shop shares one NAT address), on the real controller
// decorators. `@SkipIpThrottle()` skips every named per-IP tier
// (short/medium/long); a bare @SkipThrottle() would only skip `default`.
jest.mock('./count.service', () => ({ CountService: class CountService {} }));
jest.mock('./variance.service', () => ({
  VarianceService: class VarianceService {},
}));
jest.mock('./refund-restock.service', () => ({
  RefundRestockService: class RefundRestockService {},
}));

import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ACTOR_THROTTLE_KEY, ActorThrottlerGuard } from 'src/lib/common';
import { CountController } from './count.controller';

const handler = (name: keyof CountController): object =>
  Object.getOwnPropertyDescriptor(CountController.prototype, name)
    ?.value as object;

describe('CountController scan throttling (RX-12)', () => {
  it('skips every global per-IP tier by name', () => {
    for (const tier of ['short', 'medium', 'long']) {
      expect(
        Reflect.getMetadata(`THROTTLER:SKIP${tier}`, handler('scan')),
      ).toBe(true);
    }
  });

  it('is limited per user + business instead', () => {
    const opts = Reflect.getMetadata(ACTOR_THROTTLE_KEY, handler('scan'));
    expect(opts).toMatchObject({ scope: 'count-scans' });
    expect(Reflect.getMetadata(GUARDS_METADATA, handler('scan'))).toContain(
      ActorThrottlerGuard,
    );
  });

  it('the other count routes keep the per-IP tiers', () => {
    expect(
      Reflect.getMetadata('THROTTLER:SKIPshort', handler('saveLines')),
    ).toBeUndefined();
  });
});
