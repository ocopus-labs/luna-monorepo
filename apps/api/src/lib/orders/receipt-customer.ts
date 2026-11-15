import { ERASED_CUSTOMER_NAME, maskContact } from 'src/lib/crypto';

/**
 * CQ-16: the customer a bill or credit note prints: the name as stored on
 * the order's contact copy (readable by design, compliance PR-2) and the last
 * four phone digits (`maskContact`). Never the whole number, an email, an
 * address or a ciphertext: the same view staff screens already show, so the
 * document stays safe to show a cashier and to print.
 */
export interface OrderReceiptCustomer {
  name: string;
  phoneLast4?: string;
}

/** The customer from an order's `customerInfo`; null without a name or once erased. */
export function receiptCustomerOf(
  customerInfo: unknown,
): OrderReceiptCustomer | null {
  const masked = maskContact(customerInfo) as {
    name?: unknown;
    phoneLast4?: unknown;
  };
  const name = typeof masked.name === 'string' ? masked.name.trim() : '';
  if (!name || name === ERASED_CUSTOMER_NAME) return null;
  const last4 =
    typeof masked.phoneLast4 === 'string' && /^\d{4}$/.test(masked.phoneLast4)
      ? masked.phoneLast4
      : undefined;
  return { name, ...(last4 && { phoneLast4: last4 }) };
}

/**
 * CQ-16: order line id → HSN/SAC as the invoice printed it: the line's own
 * code from the stored tax breakdown, else the business type's default.
 */
export function lineHsnCodes(
  pricing: unknown,
  fallback: string | null | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of taxLinesOf(pricing)) {
    const hsn = t.taxCode?.trim() || fallback;
    if (t.itemId && hsn) out.set(t.itemId, hsn);
  }
  return out;
}

/**
 * F-15: whether `lineHsnCodes` would use its fallback for any line (a line
 * with no code of its own), i.e. whether the business type is needed at all.
 */
export function linesNeedHsnFallback(pricing: unknown): boolean {
  return taxLinesOf(pricing).some((t) => !!t.itemId && !t.taxCode?.trim());
}

function taxLinesOf(pricing: unknown): { itemId?: string; taxCode?: string }[] {
  return (
    (
      pricing as {
        taxBreakdown?: { items?: { itemId?: string; taxCode?: string }[] };
      } | null
    )?.taxBreakdown?.items ?? []
  );
}
