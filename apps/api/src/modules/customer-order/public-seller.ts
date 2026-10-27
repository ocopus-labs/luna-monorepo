import { validateRegistrationNumber } from 'src/modules/tax';

/**
 * The seller and tax invoice blocks of the public tracker and receipt
 * (OFF-05a, CX4), as small mappers (CH-2). `CustomerOrderService` keeps the
 * static `publicSeller` / `publicInvoice` entry points over these.
 */

/** The business fields the seller block reads. */
export interface PublicSellerSource {
  address?: unknown;
  businessInfo?: unknown;
  settings?: unknown;
}

export interface PublicSeller {
  legalName: string | null;
  gstin: string | null;
  address: string | null;
}

export interface PublicInvoice extends PublicSeller {
  number: string;
  invoicedAt: string;
  suppliedAt: string | null;
}

/** The order fields the invoice block reads. */
export interface PublicInvoiceSource {
  invoiceNumber: string | null;
  invoicedAt: Date | null;
  suppliedAt: Date | null;
  taxRegime?: string | null;
}

/** A trimmed non-empty string, else null. */
function trimmedOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * Only a value that is a GSTIN: a sole proprietor's `taxId` may be a
 * personal PAN, which must not reach a public page.
 */
function asGstin(v: unknown): string | null {
  const s = trimmedOrNull(v)?.toUpperCase() ?? null;
  return s && validateRegistrationNumber('gst_india', s).valid ? s : null;
}

/** Settings › Tax, the registration the invoice was issued under. */
function taxSettingsOf(
  business: PublicSellerSource,
): Record<string, unknown> | undefined {
  return ((business.settings ?? {}) as { tax?: Record<string, unknown> }).tax;
}

/**
 * The registration the invoice was issued under (Settings › Tax), else the
 * older business-info fields the receipt also falls back to.
 */
function sellerGstin(business: PublicSellerSource): string | null {
  const info = (business.businessInfo ?? null) as {
    gstin?: unknown;
    taxId?: unknown;
  } | null;
  return (
    asGstin(taxSettingsOf(business)?.registrationNumber) ??
    asGstin(info?.gstin) ??
    asGstin(info?.taxId)
  );
}

/** The address parts that are set, joined; null when none is. */
function sellerAddress(address: unknown): string | null {
  const a = (address ?? null) as Record<string, unknown> | null;
  if (!a) return null;
  return (
    [a.street, a.city, a.state, a.zip ?? a.postalCode]
      .filter((v): v is string => typeof v === 'string' && !!v.trim())
      .join(', ') || null
  );
}

/**
 * The seller details a printed bill shows (legal name, GSTIN, address),
 * safe for a public page: the GSTIN only when it is one.
 */
export function publicSellerOf(business: PublicSellerSource): PublicSeller {
  return {
    legalName: trimmedOrNull(taxSettingsOf(business)?.legalName),
    gstin: sellerGstin(business),
    address: sellerAddress(business.address),
  };
}

/**
 * Whether the order shows a tax invoice: numbered and dated, and not an app
 * order under s.9(5) (the operator invoices it; it never takes a number from
 * this series).
 */
function hasPublicInvoice(order: PublicInvoiceSource): boolean {
  if (!order.invoiceNumber || !order.invoicedAt) return false;
  return order.taxRegime !== 'ecom_9_5';
}

/** The tax invoice block, or null until the order is invoiced. */
export function publicInvoiceOf(
  order: PublicInvoiceSource,
  business: PublicSellerSource,
): PublicInvoice | null {
  if (!hasPublicInvoice(order)) return null;
  return {
    number: order.invoiceNumber,
    invoicedAt: order.invoicedAt.toISOString(),
    suppliedAt: order.suppliedAt?.toISOString() ?? null,
    ...publicSellerOf(business),
  };
}
