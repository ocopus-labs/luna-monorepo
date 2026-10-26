// How the manifest's `skipThrottle` boolean is derived from the throttle-skip
// decorators. Pure, so it is unit-tested apart from the ts-morph walk.
//
// `skipThrottle: true` means "every global per-IP tier is skipped". At runtime
// `@SkipThrottle(arg)` only skips the tiers named as keys of `arg`, and a bare
// `@SkipThrottle()` means `{ default: true }`, which skips nothing here because
// the tiers are named short/medium/long (`IP_THROTTLE_TIERS`, #343).

/** Decorator names that skip every per-IP tier by construction. */
export const SKIP_ALL_IP_DECORATORS = new Set(['SkipIpThrottle']);

/**
 * @param {unknown} arg the evaluated `@SkipThrottle(arg)` argument, or
 *   `undefined` for a bare `@SkipThrottle()`
 * @param {readonly string[]} tierNames the configured per-IP tier names
 * @returns {boolean} whether every tier is skipped
 */
export function skipsAllIpTiers(arg, tierNames) {
  if (!tierNames.length) throw new Error('no per-IP throttler tiers configured');
  const skip = arg === undefined ? { default: true } : arg;
  if (typeof skip !== 'object' || skip === null || Array.isArray(skip)) return false;
  return tierNames.every((name) => skip[name] === true);
}
