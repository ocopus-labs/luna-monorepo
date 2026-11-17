/**
 * Business kinds (RX-08, retail-ERP plan §6 Lane S, §8 Q4).
 *
 * A **store** is every business today: it sells. A **warehouse** is its own
 * business in the brand that holds and moves stock (suppliers, purchase
 * orders, counts, transfers, its own GSTIN) but never sells to a guest: no
 * POS, no guest pages, no QR ordering, no tables. The kind is set when the
 * franchise owner creates the business and never changes.
 *
 * Three places read it and must agree:
 * - the feature set (`getFeatureTypeConfig(type, kind)`): a warehouse is only
 *   offered `WAREHOUSE_FEATURES`, so FeatureAccessGuard and `can()` close the
 *   gated selling routes on their own;
 * - the ungated selling routes (orders, payments, cash drawer, returns,
 *   customers, ordering settings): `isStoreOnlyRoute`, denied by `can()` for
 *   every method and refused (writes) by the API's FeatureAccessGuard;
 * - the guest routes (`/public/…/:slug`, `/order-online/:slug`): the API's
 *   guest guard answers 404 for a warehouse slug.
 */

export const BUSINESS_KINDS = ['store', 'warehouse'] as const;
export type BusinessKind = (typeof BUSINESS_KINDS)[number];

export const DEFAULT_BUSINESS_KIND: BusinessKind = 'store';

export function isBusinessKind(value: unknown): value is BusinessKind {
  return (
    typeof value === 'string' &&
    (BUSINESS_KINDS as readonly string[]).includes(value)
  );
}

/** A stored kind, read defensively: anything unknown is a store (today's behaviour). */
export function businessKindOf(value: unknown): BusinessKind {
  return isBusinessKind(value) ? value : DEFAULT_BUSINESS_KIND;
}

export function isWarehouse(kind: unknown): boolean {
  return kind === 'warehouse';
}

/**
 * The registry features a warehouse may have: an allow-list, so a feature
 * added later stays off warehouses until someone decides otherwise. Still
 * intersected with the business type's own offer, and every plan gate still
 * applies.
 */
export const WAREHOUSE_FEATURES: readonly string[] = [
  'analytics',
  'menu',
  'inventory',
  // Pricing v4: the stock screens on their own (`inventory` covers it).
  'simple-stock',
  'purchasing',
  'stock-transfers',
  'inventory-automation',
  'expenses',
  'team',
  'scheduling',
  'attendance',
  'accounting-integrations',
  'accounting-ledgers',
  'einvoice',
  'ai-assistant',
];

/**
 * What a new warehouse starts with, on top of the type's core features it
 * keeps: the catalog (stock links are per variant) and stock.
 */
export const WAREHOUSE_DEFAULT_EXTRAS: readonly string[] = ['menu', 'inventory'];

/**
 * Business-scoped API segments (`/api/v1/business/:businessId/<segment>/…`)
 * that only make sense where something is sold. They carry no feature gate
 * of their own (orders and payments are core), so the warehouse refusal is
 * by route.
 */
export const STORE_ONLY_ROUTE_SEGMENTS: readonly string[] = [
  'orders',
  'payments',
  'cash-drawer',
  'returns',
  'customers',
  'ordering',
  'online-ordering',
  'storefront',
  'razorpay',
  'qr',
  'payment-credentials',
  // RX-20: commission is earned on sales (now in commerce, gated by `team`,
  // which a warehouse keeps): a warehouse sells nothing, so it sets no rates.
  'commissions',
  // The offline drain creates orders, payments and drawer movements; it is
  // also `pos`-gated, this keeps it shut even with a stray toggle.
  'sync',
  // RX-31: customers' accounts come from sales on account; a warehouse sells
  // nothing, so it has no receivables.
  'receivables',
  // RX-48: store credit and gift vouchers are sold and spent at a till.
  'stored-value',
  // RX-49: alteration tickets hang off sales.
  'alterations',
];

/**
  // RX-70: an estimate becomes a sale.
  'estimates',
 * Assistant and MCP tool scopes a warehouse never gets (RX-08): the tools
 * call the services directly, so the route refusal above can't reach them.
 * Feature-gated ones (tables, loyalty, …) already fall out with their
 * feature; they are listed so the rule holds even with a stray toggle.
 */
export const WAREHOUSE_EXCLUDED_SCOPES: readonly string[] = [
  'orders',
  'payments',
  'customers',
  'cash-drawer',
  'receipts',
  'qr',
  'reviews',
  'tables',
  'reservations',
  'waitlist',
  'delivery',
  'kitchen',
  'loyalty',
  'coupons',
  'campaigns',
];

const BUSINESS_ROUTE = /^(?:\/api\/v1)?\/business\/:businessId\/([^/?]+)/;

/**
 * Whether a business-scoped route pattern (`/api/v1/business/:businessId/orders`,
 * or the controller-relative `business/:businessId/orders`) is one a
 * warehouse never uses.
 */
export function isStoreOnlyRoute(path: string): boolean {
  const normalised = path.startsWith('/') ? path : `/${path}`;
  const match = BUSINESS_ROUTE.exec(normalised);
  return !!match && STORE_ONLY_ROUTE_SEGMENTS.includes(match[1]);
}
