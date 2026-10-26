import { SkipThrottle } from '@nestjs/throttler';

/**
 * The global per-IP throttler tiers (`CodedThrottlerGuard`), registered in
 * `AppModule`'s `ThrottlerModule.forRootAsync`. This is the one list: the
 * module reads it, and so does {@link SkipIpThrottle}.
 */
export const IP_THROTTLE_TIERS = [
  { name: 'short', ttl: 1000, limit: 15 },
  { name: 'medium', ttl: 10000, limit: 100 },
  { name: 'long', ttl: 60000, limit: 300 },
] as const;

export type IpThrottleTierName = (typeof IP_THROTTLE_TIERS)[number]['name'];

/** `{ short: true, medium: true, long: true }`, built from the tier list. */
export const SKIP_IP_THROTTLE: Readonly<Record<IpThrottleTierName, true>> =
  Object.freeze(
    Object.fromEntries(
      IP_THROTTLE_TIERS.map(({ name }) => [name, true]),
    ) as Record<IpThrottleTierName, true>,
  );

/**
 * Skip every global per-IP throttler tier on a controller or route.
 *
 * Use this, never a bare `@SkipThrottle()`: that only skips a tier named
 * `default`, and this app's tiers are named (short/medium/long), so the bare
 * form skips nothing. Route-level `@ActorThrottle(...)` budgets (per user or
 * per device) are a separate guard and still apply.
 */
export function SkipIpThrottle(): ClassDecorator & MethodDecorator {
  return SkipThrottle({ ...SKIP_IP_THROTTLE });
}
