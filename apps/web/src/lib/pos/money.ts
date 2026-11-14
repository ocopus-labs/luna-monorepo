import { formatMoney, fromMinorUnits, type PosPricing } from '@ocopus/client-core';

/** Minor units → "₹1,23,456.50" (en-IN, the business currency). */
export function money(minor: bigint, currency: string): string {
  return formatMoney(fromMinorUnits(minor, currency), currency);
}

/** What the bill's total block shows (POS-FR-16..18). */
export type QuoteView =
  | { readonly status: 'empty' }
  /** A quote for an older cart may still be shown dimmed while the new one loads. */
  | {
      readonly status: 'updating';
      readonly previous: PosPricing | null;
      /** The last quote's s.9(5) line, kept while the new one loads. */
      readonly taxNote?: string | null;
    }
  | {
      readonly status: 'ready';
      readonly pricing: PosPricing;
      /** AG-05: "Tax paid by Swiggy (9(5))" when the server charged no GST for an app order. */
      readonly taxNote?: string | null;
    }
  | {
      readonly status: 'error';
      readonly message: string;
      readonly code: string | null;
      readonly retryAfter: number | null;
    }
  /** Lines that can't be priced until the cashier fixes them ("Choose again"). */
  | { readonly status: 'blocked'; readonly message: string };

/**
 * CQ-17a (V-21): whether the bill on screen carries a service charge (the
 * shown quote, or the one before it while a new one loads). A discount is
 * "taken off before service charge and GST" only then; a shop, or a
 * takeaway bill, has no service charge to mention.
 */
export function quoteHasServiceCharge(quote: QuoteView): boolean {
  const pricing =
    quote.status === 'ready' ? quote.pricing : quote.status === 'updating' ? quote.previous : null;
  return (pricing?.serviceChargeMinor ?? 0n) > 0n;
}
