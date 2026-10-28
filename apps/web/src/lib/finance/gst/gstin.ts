/**
 * UI-0: GSTR-1, GSTR-2B and GSTR-3B are made per GSTIN, so the API answers
 * 409 `GSTR1_NO_GSTIN` for a business with GST on but no valid GSTIN. That is
 * a setup step, not a load failure: the pages show "Add your GSTIN" (with a
 * link to Settings › Tax for those who may open it) instead of an error with
 * a Retry that can never succeed.
 */
export const NO_GSTIN_CODE = 'GSTR1_NO_GSTIN';

/** The API's typed code (an `ApiError`), read by shape so any copy matches. */
export function isNoGstinError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === NO_GSTIN_CODE;
}
