/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method -- jest mock calls and decorator metadata reads */
jest.mock('@thallesp/nestjs-better-auth', () => ({
  Session: () => () => undefined,
  AllowAnonymous: () => () => undefined,
}));

import { WaitlistPublicController } from './waitlist.controller';

/** `GET public/waitlist/:token` (CX1): the waitlist tracker under `public/`. */
describe('WaitlistPublicController', () => {
  it('serves the same tracker as waitlist/track/:token, token clipped', async () => {
    const service = {
      trackPosition: jest.fn().mockResolvedValue({ status: 'waiting' }),
    };
    const controller = new WaitlistPublicController(service as never);
    await expect(controller.trackPosition('t'.repeat(300))).resolves.toEqual({
      status: 'waiting',
    });
    expect(service.trackPosition).toHaveBeenCalledWith('t'.repeat(128));
  });

  it('throttles per IP + token with a per-IP ceiling (GUEST_THROTTLE track tiers)', async () => {
    const handler = WaitlistPublicController.prototype.trackPosition;
    const meta = (k: string): unknown => Reflect.getMetadata(k, handler);
    expect(meta('THROTTLER:LIMITshort')).toBe(3);
    expect(meta('THROTTLER:TTLshort')).toBe(2000);
    // QA-7: per-IP ceilings 300 / 10 s and 1,200 / min.
    expect(meta('THROTTLER:LIMITmedium')).toBe(300);
    expect(meta('THROTTLER:TTLmedium')).toBe(10000);
    expect(meta('THROTTLER:LIMITlong')).toBe(1200);
    expect(meta('THROTTLER:TTLlong')).toBe(60000);
    const tracker = meta('THROTTLER:TRACKERshort') as (
      r: unknown,
    ) => Promise<string>;
    await expect(
      tracker({ ip: '1.2.3.4', params: { token: 'Tok' } }),
    ).resolves.toContain('tok');
  });
});
