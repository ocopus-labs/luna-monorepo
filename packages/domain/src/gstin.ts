/**
 * GSTIN registry rules (RX-23, retail-erp-plan §6 lane D). One GSTIN is one
 * registration (a PAN in one state); a company's outlets in that state share
 * it, so their invoices, credit notes, debit notes and delivery challans all
 * belong to one set of series that Rule 46(b)/53/55 wants unique per FY.
 *
 * A GSTIN is 15 characters:
 *
 *   `27` state code · `AAPFU0939F` PAN · `1` entity number · `Z` · `V` check
 *
 * The check character is the GSTN mod-36 checksum over the first 14. Pure and
 * dependency-free: the API checks it on save and the web previews with it.
 */
import { GSTIN_PATTERN, INDIAN_STATES } from './onboarding';
import { compactInvoicePrefix } from './invoice-number';

/**
 * State codes a GSTIN may start with: every current state and UT
 * (`INDIAN_STATES`), plus `25` (Daman & Diu) and `28` (Andhra Pradesh before
 * 2014), whose older registrations are still live, and `97` (Other
 * Territory). `99` (Centre Jurisdiction) is not issued to taxpayers.
 */
export const GSTIN_STATE_CODES: ReadonlySet<string> = new Set([
  ...INDIAN_STATES.map((s) => s.gstCode),
  '25',
  '28',
  '97',
]);

const GSTIN_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export type GstinProblem = 'required' | 'format' | 'state' | 'checksum';

export type GstinCheck =
  | { readonly valid: true; readonly gstin: string; readonly stateCode: string; readonly pan: string }
  | { readonly valid: false; readonly problem: GstinProblem };

/**
 * A GSTIN as stored and compared: upper case, no spaces, dashes or dots
 * (pasted ones often have them). Null when nothing is left. Does not check
 * validity; `checkGstin` does.
 */
export function normalizeGstin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/[\s.-]/g, '').toUpperCase();
  return v || null;
}

/** The GSTN check character for the first 14 characters. */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const idx = GSTIN_ALPHABET.indexOf(first14[i] ?? '');
    const product = idx * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_ALPHABET[(36 - (sum % 36)) % 36]!;
}

/** Format, state code and checksum of a GSTIN (normalised first). */
export function checkGstin(value: unknown): GstinCheck {
  const gstin = normalizeGstin(value);
  if (!gstin) return { valid: false, problem: 'required' };
  if (!GSTIN_PATTERN.test(gstin)) return { valid: false, problem: 'format' };
  const stateCode = gstin.slice(0, 2);
  if (!GSTIN_STATE_CODES.has(stateCode)) return { valid: false, problem: 'state' };
  if (gstin[14] !== gstinCheckCharacter(gstin)) return { valid: false, problem: 'checksum' };
  return { valid: true, gstin, stateCode, pan: gstin.slice(2, 12) };
}

export function isValidGstin(value: unknown): boolean {
  return checkGstin(value).valid;
}

/**
 * The GSTIN a business issues GST documents under: Settings › Tax
 * `registrationNumber` when the regime is `gst_india` and it is a valid
 * GSTIN, normalised; else null. `settings` is the business `settings` JSON.
 * Tax switched off still counts: the outlet is registered, and switching it
 * back on numbers documents again.
 */
export function registeredGstinOf(settings: unknown): string | null {
  const tax =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings as { tax?: unknown }).tax
      : null;
  if (!tax || typeof tax !== 'object' || Array.isArray(tax)) return null;
  const { regime, registrationNumber } = tax as { regime?: unknown; registrationNumber?: unknown };
  if (regime !== 'gst_india') return null;
  const check = checkGstin(registrationNumber);
  return check.valid ? check.gstin : null;
}

/**
 * What two outlets on one GSTIN must not share: the compact prefix every
 * series prints (`INV2627/000001`, `/C…`, `/D…`, `/T…`; see
 * `compactInvoicePrefix`), upper-cased because the portals compare document
 * numbers without case. Two outlets with the same key would issue the same
 * numbers in the same FY.
 */
export function seriesPrefixKey(prefix: string | null | undefined): string {
  return compactInvoicePrefix(prefix).toUpperCase();
}
