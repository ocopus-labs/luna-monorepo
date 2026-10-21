/**
 * Product flags (PostHog plan §1.6): the closed list of feature flags the
 * apps may read, each with the value used when flags haven't loaded, the
 * flag service is unreachable, the device is offline or analytics is off.
 *
 * A flag is a rollout switch, never a permission or an entitlement: what a
 * person may do stays the API-evaluated capability set, and what a business
 * has turned on stays `@RequireBusinessFeature`. The API evaluates flags
 * itself and hands the values to the app, so reading one sends nothing.
 */

export type ProductFlagSpec =
  | { readonly kind: 'boolean'; readonly default: boolean }
  | { readonly kind: 'variant'; readonly variants: readonly string[]; readonly default: string };

export const PRODUCT_FLAGS = {
  /**
   * Session recording on the Android app, off by default (the recorder costs
   * too much on a low-end tablet). On only for a targeted device or business
   * while chasing a problem, and still only with the person's consent.
   */
  replay_android: { kind: 'boolean', default: false },
} as const satisfies Readonly<Record<string, ProductFlagSpec>>;

export type ProductFlagKey = keyof typeof PRODUCT_FLAGS;

export type ProductFlagValue<K extends ProductFlagKey> = (typeof PRODUCT_FLAGS)[K] extends { kind: 'boolean' }
  ? boolean
  : string;

export type ProductFlagValues = { -readonly [K in ProductFlagKey]: ProductFlagValue<K> };

export function isProductFlag(key: string): key is ProductFlagKey {
  return Object.prototype.hasOwnProperty.call(PRODUCT_FLAGS, key);
}

/** Every flag at its default. */
export function defaultProductFlags(): ProductFlagValues {
  const out: Record<string, boolean | string> = {};
  for (const [key, spec] of Object.entries(PRODUCT_FLAGS) as [string, ProductFlagSpec][]) out[key] = spec.default;
  return out as ProductFlagValues;
}

/**
 * The catalog's flags read from `raw` (what the flag service or the API
 * returned): a known key with a value of the right kind is kept, anything
 * else falls back to the default, and unknown keys are dropped.
 */
export function productFlagsFrom(raw: unknown): ProductFlagValues {
  const out = defaultProductFlags() as Record<string, boolean | string>;
  if (!raw || typeof raw !== 'object') return out as ProductFlagValues;
  const input = raw as Record<string, unknown>;
  for (const [key, spec] of Object.entries(PRODUCT_FLAGS) as [string, ProductFlagSpec][]) {
    const v = input[key];
    if (spec.kind === 'boolean' ? typeof v === 'boolean' : typeof v === 'string' && spec.variants.includes(v)) {
      out[key] = v as boolean | string;
    }
  }
  return out as ProductFlagValues;
}
