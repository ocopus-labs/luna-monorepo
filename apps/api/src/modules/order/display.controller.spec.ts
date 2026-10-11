jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
  };
});
jest.mock('./display.service', () => ({
  DisplayService: class DisplayService {},
}));

import 'reflect-metadata';
import { DisplayController } from './display.controller';

/**
 * Phase A follow-up: the board's 5/2 s · 60/min limits count per client IP
 * and slug, so several restaurants' boards behind one NAT address don't trip
 * each other's limit. The global `long` tier is left on the IP.
 */
describe('DisplayController queue limits', () => {
  const handler = Object.getOwnPropertyDescriptor(
    DisplayController.prototype,
    'getDisplayQueue',
  )?.value as object;
  const meta = (key: string): unknown => Reflect.getMetadata(key, handler);

  it('keeps 5 per 2 s and 60 per minute', () => {
    expect(meta('THROTTLER:LIMITshort')).toBe(5);
    expect(meta('THROTTLER:TTLshort')).toBe(2000);
    expect(meta('THROTTLER:LIMITmedium')).toBe(60);
    expect(meta('THROTTLER:TTLmedium')).toBe(60000);
  });

  it('keys both windows on IP + slug, and leaves `long` to the global IP key', async () => {
    const short = meta('THROTTLER:TRACKERshort') as (
      r: unknown,
    ) => Promise<string>;
    const medium = meta('THROTTLER:TRACKERmedium') as (
      r: unknown,
    ) => Promise<string>;
    const req = { ip: '203.0.113.5', headers: {}, params: { slug: 'chai' } };
    await expect(short(req)).resolves.toBe('203.0.113.5|slug:chai');
    await expect(medium(req)).resolves.toBe('203.0.113.5|slug:chai');
    expect(meta('THROTTLER:TRACKERlong')).toBeUndefined();
  });
});
