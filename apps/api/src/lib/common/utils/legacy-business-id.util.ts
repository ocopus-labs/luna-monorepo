/**
 * FND-1 wire compatibility. Prisma calls the tenant key `businessId` now
 * (column `restaurant_id` until FND-1b), but several staff routes return
 * Prisma rows as they are, and their clients (and every installed app) read
 * `restaurantId`. FND-2 switched our clients to `businessId`, but installed
 * apps on older builds still read `restaurantId`, so until FND-3 (the
 * `devices.app_version` census) those responses carry the old name beside
 * the new one: each plain object with a `businessId` and no
 * `restaurantId` gets `restaurantId` with the same value. Additive only;
 * nothing is removed or renamed.
 *
 * Up to 6 levels deep (`{ orders: [{ table: … }] }`), like
 * `presentContactDeep`. Dates, Decimals and other class instances are left
 * alone; objects are copied, never mutated (rows may be cached).
 */
export const LEGACY_BUSINESS_ID_KEY = 'restaurantId';

type Json = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Json => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

export function withLegacyBusinessId<T>(value: T, depth = 0): T {
  if (depth > 6) return value;
  if (Array.isArray(value)) {
    return value.map((v) => withLegacyBusinessId(v, depth + 1)) as T;
  }
  if (!isPlainObject(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = withLegacyBusinessId(v, depth + 1);
  }
  if (
    typeof out.businessId === 'string' &&
    !Object.prototype.hasOwnProperty.call(out, LEGACY_BUSINESS_ID_KEY)
  ) {
    out[LEGACY_BUSINESS_ID_KEY] = out.businessId;
  }
  return out as T;
}
