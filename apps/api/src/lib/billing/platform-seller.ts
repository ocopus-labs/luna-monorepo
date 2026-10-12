import { validateRegistrationNumber } from 'src/modules/tax/utils/tax-validators';
import { billingConfig } from './billing-config';
import {
  gstStateName,
  isValidDocumentPrefix,
  normaliseGstin,
  rateBpOf,
} from './platform-invoice';

/**
 * Ocopus Labs as the seller on its own GST invoices (Razorpay brief §8.1, §11,
 * BE-INV-02, BE-INV-11). Read from the env on every call (tests set it) and
 * snapshotted onto each invoice, so an env change never rewrites a past
 * invoice.
 *
 * | Env | Default | Meaning |
 * |---|---|---|
 * | `PLATFORM_SELLER_LEGAL_NAME` | — | Legal name as on the GST registration |
 * | `PLATFORM_SELLER_TRADE_NAME` | legal name | Trade name |
 * | `PLATFORM_SELLER_GSTIN` | — | Our GSTIN (format, checksum, state = `PLATFORM_SELLER_STATE_CODE`) |
 * | `PLATFORM_SELLER_ADDRESS` | — | Principal place of business, one line |
 * | `PLATFORM_SELLER_STATE_CODE` | GSTIN prefix | GST state code, two digits |
 * | `PLATFORM_SELLER_CIN` | — | Company identification number (optional) |
 * | `PLATFORM_SELLER_INVOICE_EMAIL` | — | Contact printed on invoices (optional) |
 * | `PLATFORM_SELLER_SIGNATORY` | — | Authorised signatory name (optional) |
 * | `PLATFORM_SAC_CODE` | `998315` | **CA to confirm (D10)** |
 * | `PLATFORM_INVOICE_PREFIX` | `OC` | Invoice series prefix |
 * | `PLATFORM_CREDIT_NOTE_PREFIX` | `OCCN` | Credit-note series prefix |
 * | `PLATFORM_EINVOICE_ENABLED` | `false` | IRN registration (no provider yet, D13) |
 *
 * The GST rate is `BILLING_GST_RATE_PERCENT` (18) from `billingConfig()`.
 * Plain function, no `@Injectable` (src/lib).
 */

export interface PlatformSellerSnapshot {
  legalName: string;
  tradeName: string;
  gstin: string;
  /** Derived from the GSTIN (characters 3–12). */
  pan: string;
  address: string;
  stateCode: string;
  stateName: string;
  cin: string | null;
  email: string | null;
  signatory: string | null;
}

export interface PlatformInvoiceConfig {
  seller: PlatformSellerSnapshot | null;
  /** What's missing or wrong; empty when invoices can be issued. */
  problems: string[];
  sac: string;
  invoicePrefix: string;
  creditNotePrefix: string;
  rateBp: number;
  einvoiceEnabled: boolean;
}

function env(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

export const DEFAULT_PLATFORM_SAC = '998315';

export function platformInvoiceConfig(): PlatformInvoiceConfig {
  const problems: string[] = [];
  const legalName = env('PLATFORM_SELLER_LEGAL_NAME');
  const gstin = normaliseGstin(env('PLATFORM_SELLER_GSTIN'));
  const address = env('PLATFORM_SELLER_ADDRESS');
  const stateCode =
    env('PLATFORM_SELLER_STATE_CODE') ?? gstin?.slice(0, 2) ?? null;
  const sac = env('PLATFORM_SAC_CODE') ?? DEFAULT_PLATFORM_SAC;
  const invoicePrefix = (env('PLATFORM_INVOICE_PREFIX') ?? 'OC').toUpperCase();
  const creditNotePrefix = (
    env('PLATFORM_CREDIT_NOTE_PREFIX') ?? 'OCCN'
  ).toUpperCase();

  if (!legalName) problems.push('PLATFORM_SELLER_LEGAL_NAME is not set');
  if (!address) problems.push('PLATFORM_SELLER_ADDRESS is not set');
  if (!gstin) {
    problems.push('PLATFORM_SELLER_GSTIN is not set');
  } else {
    const check = validateRegistrationNumber('gst_india', gstin);
    if (!check.valid) {
      problems.push(`PLATFORM_SELLER_GSTIN is invalid (${check.error})`);
    }
  }
  if (!stateCode || !gstStateName(stateCode)) {
    problems.push('PLATFORM_SELLER_STATE_CODE is not a GST state code');
  } else if (gstin && gstin.slice(0, 2) !== stateCode) {
    problems.push(
      'PLATFORM_SELLER_STATE_CODE does not match the state in PLATFORM_SELLER_GSTIN',
    );
  }
  if (!/^\d{6}$/.test(sac)) {
    problems.push('PLATFORM_SAC_CODE must be the six-digit SAC');
  }
  if (!isValidDocumentPrefix(invoicePrefix)) {
    problems.push('PLATFORM_INVOICE_PREFIX does not fit a 16-character number');
  }
  if (!isValidDocumentPrefix(creditNotePrefix)) {
    problems.push(
      'PLATFORM_CREDIT_NOTE_PREFIX does not fit a 16-character number',
    );
  }
  if (invoicePrefix === creditNotePrefix) {
    problems.push('Invoices and credit notes need different prefixes');
  }

  let rateBp = 1800;
  try {
    rateBp = rateBpOf(billingConfig().gstRatePercent);
  } catch {
    problems.push('BILLING_GST_RATE_PERCENT is out of range');
  }

  const seller: PlatformSellerSnapshot | null =
    problems.length === 0
      ? {
          legalName: legalName,
          tradeName: env('PLATFORM_SELLER_TRADE_NAME') ?? legalName,
          gstin: gstin,
          pan: gstin.slice(2, 12),
          address: address,
          stateCode: stateCode,
          stateName: gstStateName(stateCode),
          cin: env('PLATFORM_SELLER_CIN'),
          email: env('PLATFORM_SELLER_INVOICE_EMAIL'),
          signatory: env('PLATFORM_SELLER_SIGNATORY'),
        }
      : null;

  const einvoiceRaw = (env('PLATFORM_EINVOICE_ENABLED') ?? '').toLowerCase();
  return {
    seller,
    problems,
    sac,
    invoicePrefix,
    creditNotePrefix,
    rateBp,
    einvoiceEnabled: einvoiceRaw === 'true' || einvoiceRaw === '1',
  };
}

/**
 * Boot checks (BE-INV-02, BE-INV-11). Returns the reasons the API must not
 * start; the caller throws. Invoices are needed whenever a gateway that is
 * not a merchant of record can charge: the fake (dev/e2e) and, from phase B,
 * Razorpay. With Dodo as merchant of record an incomplete config is fine.
 *
 * - Production with own invoices required: the seller config must be complete.
 * - A seller GSTIN that is set but invalid is refused everywhere: a wrong
 *   GSTIN on a tax invoice is worse than none.
 * - `PLATFORM_EINVOICE_ENABLED=true` without an IRN provider is refused:
 *   there is no provider yet (D13), and pretending would issue B2B invoices
 *   that are not valid once e-invoicing applies.
 */
export function platformInvoiceBootProblems(opts: {
  ownInvoicesRequired: boolean;
  production: boolean;
  einvoiceProviderAvailable: boolean;
}): string[] {
  const cfg = platformInvoiceConfig();
  const out: string[] = [];
  const gstinSetButBad = cfg.problems.filter((p) =>
    p.startsWith('PLATFORM_SELLER_GSTIN is invalid'),
  );
  out.push(...gstinSetButBad);
  if (opts.ownInvoicesRequired && opts.production) {
    out.push(...cfg.problems.filter((p) => !gstinSetButBad.includes(p)));
  }
  if (cfg.einvoiceEnabled && !opts.einvoiceProviderAvailable) {
    out.push(
      'PLATFORM_EINVOICE_ENABLED=true but no e-invoice (IRN) provider is configured',
    );
  }
  return out;
}
