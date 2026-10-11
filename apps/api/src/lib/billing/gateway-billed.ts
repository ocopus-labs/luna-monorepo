/**
 * "Is this row billed by a payment gateway?" (billing-razorpay brief G9,
 * BE-RZP-03). Before Razorpay the answer was `source === 'dodo'`, written
 * out in entitlement, MRR, the admin metrics and the DTOs. A Razorpay row
 * read through one of those would count as Free. Every reader asks here
 * instead; `gateway-billed.spec.ts` fails if a raw `source === 'dodo'`
 * entitlement check comes back outside this file (a Dodo-only path marks
 * its line `dodo-only`).
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

/** Sources whose row is billed by a gateway subscription. */
export const GATEWAY_BILLED_SOURCES = ['dodo', 'razorpay'] as const;
export type GatewayBilledSource = (typeof GATEWAY_BILLED_SOURCES)[number];

/** For Prisma: `where: { source: GATEWAY_BILLED_WHERE }`. */
export const GATEWAY_BILLED_WHERE = {
  in: [...GATEWAY_BILLED_SOURCES] as string[],
};

export function isGatewayBilled(
  row: { source: string } | null | undefined,
): boolean {
  return (
    !!row && (GATEWAY_BILLED_SOURCES as readonly string[]).includes(row.source)
  );
}

export interface GatewayIds {
  source: string;
  dodoSubscriptionId?: string | null;
  razorpaySubscriptionId?: string | null;
}

/** The gateway that bills the row, or null (Free, trial, comp, admin). */
export function gatewayOfRow(
  row: GatewayIds | null | undefined,
): GatewayBilledSource | null {
  if (!row) return null;
  if (row.source === 'razorpay' && row.razorpaySubscriptionId)
    return 'razorpay';
  if (row.source === 'dodo' && row.dodoSubscriptionId) return 'dodo';
  return null;
}

/** The gateway's subscription id for the row (Dodo or Razorpay), or null. */
export function gatewaySubscriptionIdOf(
  row: GatewayIds | null | undefined,
): string | null {
  switch (gatewayOfRow(row)) {
    case 'razorpay':
      return row.razorpaySubscriptionId;
    case 'dodo':
      return row.dodoSubscriptionId;
    default:
      return null;
  }
}

/** A gateway subscription backs the row (it was paid for at some point). */
export function hasGatewaySubscription(
  row: GatewayIds | null | undefined,
): boolean {
  return gatewayOfRow(row) !== null;
}

/** A Dodo-billed row: the only rows Dodo's API may be called for. */
export function isDodoRow(row: GatewayIds | null | undefined): boolean {
  return gatewayOfRow(row) === 'dodo';
}

/** A Razorpay-billed row. */
export function isRazorpayRow(row: GatewayIds | null | undefined): boolean {
  return gatewayOfRow(row) === 'razorpay';
}
