import type { PosQuoteLoyalty } from '@ocopus/client-core';

/**
 * What the bill needs to show coupon and points (customers-brief §5.3).
 * Every figure is the server's (the quote's offer, the loyalty summary).
 */
export interface TicketPromotions {
  /** The `coupons` feature is on: the bill has a coupon row. */
  readonly couponsOn: boolean;
  /** A customer is attached and `loyalty` is on: their points, and Redeem. */
  readonly points: {
    /** "Asha R". */
    readonly shortName: string;
    /** `null` until the balance has loaded. */
    readonly balance: number | null;
    readonly tierName: string | null;
    /** The quote's offer for this bill; `null` before the first quote. */
    readonly offer: PosQuoteLoyalty | null;
  } | null;
}

/** "Asha Rao" → "Asha R"; one word stays as it is. */
export function shortName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return words[0] ?? '';
  return `${words[0]} ${words[words.length - 1]!.charAt(0).toUpperCase()}`;
}
