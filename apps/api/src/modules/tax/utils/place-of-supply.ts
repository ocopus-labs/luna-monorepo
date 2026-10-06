/**
 * Place-of-supply resolution for India GST.
 *
 * Whether a sale attracts CGST+SGST (intra-state) or IGST (inter-state) depends
 * on the *place of supply*, and the rule differs by what is being supplied:
 *
 * - **Services** (restaurant/catering, salon, spa, clinic, gym): the place of
 *   supply is where the service is actually performed — i.e. the supplier's own
 *   location. This holds even when the customer is registered in another state,
 *   and it holds for takeaway and food delivery too, because the underlying
 *   supply is still restaurant service. These are therefore *always* intra-state.
 *
 * - **Goods** (retail, wholesale): the place of supply follows the buyer /
 *   delivery location, so an out-of-state buyer makes the supply inter-state
 *   and IGST applies.
 *
 * Getting this backwards in either direction is a real tax error, so the
 * distinction is explicit here rather than implied at the call sites.
 */

export type SupplyType = 'goods' | 'service';

/**
 * Business types whose output is a supply of GOODS. Everything else is treated
 * as a service performed at the supplier's premises.
 *
 * Keep in sync with the business types in
 * `src/modules/business/config/feature-registry.ts`.
 */
const GOODS_BUSINESS_TYPES = new Set(['retail', 'wholesale', 'grocery']);

export function getSupplyType(
  businessType: string | null | undefined,
): SupplyType {
  if (!businessType) return 'service';
  return GOODS_BUSINESS_TYPES.has(businessType.trim().toLowerCase())
    ? 'goods'
    : 'service';
}

/**
 * Extract the GST state code from a GSTIN.
 *
 * The first two characters of a GSTIN are the state code (01–38) — the same
 * code space as `TaxSettings.regionCode` (see `INDIAN_STATES` in
 * `regime-config.ts`), so the two are directly comparable.
 *
 * Returns `undefined` for anything that isn't a plausible GSTIN rather than
 * guessing — an unparseable GSTIN must not silently become a state code.
 */
export function deriveStateCodeFromGstin(
  gstin: string | null | undefined,
): string | undefined {
  if (!gstin) return undefined;

  const normalized = gstin.trim().toUpperCase();
  if (!/^\d{2}/.test(normalized)) return undefined;

  const stateCode = normalized.substring(0, 2);
  const numeric = Number.parseInt(stateCode, 10);

  // Valid GST state codes are 01–38 (mirrors `tax-validators.ts`).
  if (numeric < 1 || numeric > 38) return undefined;

  return stateCode;
}

export interface PlaceOfSupplyInput {
  /** The business's own GST state code (`TaxSettings.regionCode`). */
  businessRegionCode: string;
  /** `Restaurant.type` — drives the goods-vs-service rule. */
  businessType?: string | null;
  /** The customer's GSTIN, if this is a registered (B2B) buyer. */
  customerGstin?: string | null;
}

/**
 * Resolve the place-of-supply state code for an order.
 *
 * Returns the *supplier's* state for service supplies (making the sale
 * intra-state), and the buyer's state for goods supplies when it can be
 * determined from their GSTIN. Falls back to the supplier's state whenever the
 * buyer's state is unknown — an unregistered/walk-in buyer is treated as local,
 * which is the correct default for an over-the-counter sale.
 */
export function resolvePlaceOfSupply({
  businessRegionCode,
  businessType,
  customerGstin,
}: PlaceOfSupplyInput): string {
  if (getSupplyType(businessType) === 'service') {
    return businessRegionCode;
  }

  return deriveStateCodeFromGstin(customerGstin) ?? businessRegionCode;
}
