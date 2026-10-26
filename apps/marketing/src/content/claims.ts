import { FEATURE_REGISTRY, KDS_THRESHOLDS, TIER_LABELS } from '@ocopus/domain';

/**
 * The claims allowlist (marketing-brief §4.5, D8, G3). The pricing table,
 * the home page's capability lines and (in Phase B) the feature pages render
 * only from this list. Each entry names the `apps/web` route directories that
 * prove it ships; `test/claims.test.ts` fails when a route is missing, a
 * module slug isn't in the registry or is deferred, or a denylisted claim
 * appears.
 *
 * Routes are relative to `apps/web/src/routes`.
 */

const T = '(protected)/[business]/[slug]';

/** "Pro", from the registry: copy that names a feature's plan can't drift from it. */
const tierOf = (slug: string): string => {
  const f = FEATURE_REGISTRY.find((x) => x.slug === slug);
  if (!f) throw new Error(`claims: ${slug} is not in the feature registry`);
  return TIER_LABELS[f.minimumTier];
};

export interface ModuleClaim {
  /** `FEATURE_REGISTRY` slug. */
  readonly slug: string;
  /** Route directories in apps/web that prove it ships. */
  readonly shippedIn: readonly string[];
  /** One specific, code-backed line. */
  readonly line: string;
  /**
   * A plan promise with no screen of its own (priority support): no route
   * proves it, so `shippedIn` may be empty. Every other claim needs a route.
   */
  readonly service?: true;
}

/** Shipped capabilities that aren't registry modules (they ride on a core module). */
export interface CapabilityClaim {
  readonly id: string;
  readonly label: string;
  readonly shippedIn: readonly string[];
  readonly line: string;
}

export const MODULE_CLAIMS: readonly ModuleClaim[] = [
  { slug: 'pos', shippedIn: [`${T}/pos`], line: 'Dine-in, takeaway and tables on one bill; split by item or by payment method.' },
  { slug: 'orders', shippedIn: [`${T}/orders`], line: 'Every open order in one list, with its table, its items and where it is in the kitchen.' },
  {
    slug: 'kds',
    shippedIn: [`${T}/kitchen-display`],
    line: `Tickets by station; a ticket turns red at ${KDS_THRESHOLDS.criticalMinutes} minutes.`,
  },
  { slug: 'tables', shippedIn: [`${T}/tables`, `${T}/tables/layout`], line: 'A floor plan with seat-accurate tables, coloured by status; merge and transfer.' },
  { slug: 'reservations', shippedIn: [`${T}/tables/reservations`], line: 'Bookings on a timeline, seated straight onto a table.' },
  { slug: 'qr-ordering', shippedIn: ['(store)/order/[slug]', `${T}/tables/qr`], line: 'A QR per table; staff accept every order, and you can let only seated tables order.' },
  {
    slug: 'online-ordering',
    shippedIn: ['(store)/order-online/[slug]', `${T}/settings/online-ordering`],
    line: 'Your own ordering page with no commission: customers order ahead and pay at the counter or online through your gateway.',
  },
  {
    slug: 'online-bookings',
    shippedIn: ['(store)/booking', `${T}/settings/online-bookings`],
    line: 'Guests book a table from your page; the booking lands on the reservations timeline.',
  },
  { slug: 'reviews', shippedIn: [`${T}/reviews`, '(store)/order-online/[slug]/reviews'], line: 'Guests review a visit and rate dishes; you moderate what appears on your public reviews page.' },
  {
    slug: 'guest-page-themes',
    shippedIn: [`${T}/settings/guest-pages`],
    line: 'Your guest page in your colours, with a banner, an announcement and featured dishes.',
  },
  { slug: 'menu', shippedIn: [`${T}/menu`], line: 'Items, categories and modifiers, with bulk import.' },
  { slug: 'inventory', shippedIn: [`${T}/inventory`], line: 'Stock comes off by recipe as you sell.' },
  {
    slug: 'delivery',
    shippedIn: [`${T}/delivery/active`, `${T}/delivery/zones`, `${T}/delivery/drivers`, `${T}/settings/delivery`],
    line: 'Your own delivery: zones and charges, cash-on-delivery rules, a drivers board and a tracking link for the customer.',
  },
  { slug: 'customers', shippedIn: [`${T}/customers`], line: 'Customer phone numbers and emails are encrypted and masked in staff lists.' },
  { slug: 'loyalty', shippedIn: [`${T}/loyalty`], line: 'Points earned on what the customer paid.' },
  { slug: 'coupons', shippedIn: [`${T}/coupons`], line: 'Discount codes for the counter.' },
  { slug: 'campaigns', shippedIn: [`${T}/campaigns`], line: 'Customer segments and email campaigns, with consent per channel.' },
  { slug: 'team', shippedIn: [`${T}/team`], line: 'Staff see what they need and no money figures; managers approve voids and refunds.' },
  { slug: 'scheduling', shippedIn: [`${T}/team/schedule`, `${T}/team/leave`], line: 'A weekly rota and leave requests.' },
  { slug: 'attendance', shippedIn: [`${T}/team/attendance`], line: 'Clock in and out, with shifts a manager can correct.' },
  { slug: 'expenses', shippedIn: [`${T}/expenses`], line: 'Expenses with approvals.' },
  { slug: 'analytics', shippedIn: [`${T}/dashboard`], line: 'Today against the same day last week.' },
  {
    slug: 'full-analytics',
    shippedIn: [`${T}/dashboard/analytics`, `${T}/dashboard/reports`, `${T}/exports`],
    line: 'Trends, item and staff reports, and exports.',
  },
  {
    slug: 'ai-assistant',
    shippedIn: [`${T}/assistant`],
    line: 'Ask about orders, menu, stock and team in plain words; it asks you before it changes anything.',
  },
  {
    slug: 'daily-summary-email',
    shippedIn: [`${T}/settings/notifications`],
    line: 'Each morning, yesterday’s sales, orders and stock by email, at the time you set.',
  },
  {
    slug: 'daily-summary',
    shippedIn: [`${T}/settings/notifications`],
    line: 'The same morning summary on WhatsApp.',
  },
  {
    slug: 'white-label',
    shippedIn: [`${T}/settings/guest-pages`],
    line: 'No “Powered by” mark on your guest pages, guest emails and receipts: only your brand.',
  },
  {
    slug: 'accounting-integrations',
    shippedIn: [`${T}/exports`],
    line: 'Export files in the formats accountants use: Tally, Zoho Books, QuickBooks and Xero.',
  },
  {
    slug: 'priority-support',
    shippedIn: [],
    service: true,
    line: 'Priority support on WhatsApp and phone.',
  },
];

export const CAPABILITY_CLAIMS: readonly CapabilityClaim[] = [
  { id: 'waitlist', label: 'Waitlist', shippedIn: [`${T}/waitlist`, `${T}/tables/waitlist`], line: 'A waitlist with quoted waits.' },
  { id: 'cash-drawer', label: 'Cash drawer', shippedIn: [`${T}/cash-drawer`], line: 'Open and close the drawer; the difference is recorded.' },
  { id: 'gst', label: 'GST returns', shippedIn: [`${T}/gst`], line: "The month's GST return: B2B, B2CL, B2CS and the HSN/SAC summary." },
  {
    id: 'exports',
    label: 'Exports',
    shippedIn: [`${T}/exports`],
    line: `Export to CSV on every plan; Tally, Zoho Books, QuickBooks and Xero files on ${tierOf('accounting-integrations')} and above.`,
  },
  { id: 'payments', label: 'Payments', shippedIn: [`${T}/payments`, `${T}/settings`], line: 'Cash, card, UPI or split; connect your own Razorpay or Stripe account.' },
  { id: 'kot', label: 'Kitchen tickets', shippedIn: [`${T}/pos`], line: 'Kitchen order tickets (KOT) print from the browser, sized for 80 mm rolls, on every plan.' },
  { id: 'manager-approval', label: 'Manager approval', shippedIn: [`${T}/pos`], line: 'A discount above 20% needs a manager’s PIN on the cashier’s device; every step is logged.' },
  { id: 'kitchen-stations', label: 'Kitchen stations', shippedIn: [`${T}/settings/kitchen-stations`], line: 'Each menu category goes to one station, such as a tandoor, a dosa counter or the bar.' },
  { id: 'ready-to-serve', label: 'Ready to serve', shippedIn: [`${T}/settings/kitchen-stations`, `${T}/menu`], line: 'Items marked ready to serve skip the kitchen ticket and never hold up the order.' },
  { id: 'qr-approval', label: 'QR approvals', shippedIn: [`${T}/orders/(lists)/pending-approval`], line: 'A guest’s QR order waits for staff to accept it before it reaches the kitchen.' },
  { id: 'order-board', label: 'Order board', shippedIn: ['(public)/display/[slug]', `${T}/settings/order-board`], line: 'A screen that shows order numbers as they’re ready for pickup.' },
  { id: 'menu-import', label: 'Menu import', shippedIn: ['(protected)/business/setup'], line: 'Import up to 500 items from a CSV during setup, or start from a menu template.' },
  { id: 'multi-outlet', label: 'Several outlets', shippedIn: ['(protected)/business/setup', `${T}/dashboard`], line: 'One account for several outlets, a switcher between them, and your other outlets’ sales today on the dashboard.' },
  { id: 'purchasing', label: 'Purchasing', shippedIn: [`${T}/inventory/purchase-orders`, `${T}/inventory/suppliers`, `${T}/inventory/wastage`], line: 'Suppliers, purchase orders, receiving and wastage with reasons.' },
  {
    id: 'daily-summary',
    label: 'Daily summary',
    shippedIn: [`${T}/settings/notifications`, '(protected)/dashboard/notifications'],
    line: `Each morning, yesterday’s sales, orders and stock by email on every plan, or on WhatsApp from ${tierOf('daily-summary')}, at the time you set.`,
  },
  { id: 'credit-notes', label: 'Credit notes', shippedIn: [`${T}/gst`], line: 'Every refund issues a credit note against the original invoice.' },
];

/**
 * Words only a comparison or a guide may use, because they name another
 * product to compare with, or say plainly that we don't integrate with it.
 * Everywhere else they stay denied.
 */
export const COMPARISON_ONLY_PHRASES = ['Petpooja', 'Swiggy', 'Zomato', 'works offline', 'offline mode'] as const;

/**
 * Never rendered (§4.5): parked, unbuilt or out-of-scope features. The
 * module slugs are checked against MODULE_CLAIMS; the words are checked
 * against every rendered page in test/claims.test.ts and dist/ in
 * scripts/check-dist.mjs.
 */
export const DENIED_SLUGS = ['appointments', 'services', 'memberships', 'classes', 'franchise', 'custom-domain'] as const;

/**
 * Registry features that ship but aren't claimed on the site yet, each with
 * the reason. With MODULE_CLAIMS and DENIED_SLUGS this covers the whole
 * registry: a feature added to the registry fails test/pricing-claims.test.ts
 * until someone decides which list it belongs to, so the pricing table can't
 * silently fall behind the plans again.
 */
export const UNCLAIMED: Readonly<Record<string, string>> = {
  'lan-hub':
    'The outlet hub keeps tills selling without the internet; the site still says billing needs a connection, so offline is claimed nowhere until that copy is rewritten as one change.',
  'inventory-automation': 'Auto-reorder rules and suggestions have no screen in the web app yet.',
  api: 'API keys are on Enterprise, but no launch business type offers the module yet, so the Enterprise row says “priced with you” instead.',
  // Retail + ERP slugs reserved by RX-01 (retail-erp-plan §6): registered,
  // unbacked, retail only. Each lane moves its slug when the screen ships.
  purchasing: 'Purchasing v2 (bills, debit notes, payables) is reserved for the retail ERP build and has no screen yet.',
  'stock-transfers': 'Branch and warehouse stock transfers are reserved for the retail ERP build and have no screen yet.',
  'accounting-ledgers':
    'In-app books (day book, ledgers, trial balance, P&L, period lock) ship since RX-30, but only retail and warehouses are offered them and the site sells restaurants, so they stay unclaimed until the retail pages exist.',
  einvoice: 'E-invoice and e-way bill upload files are reserved for the retail ERP build and not built yet.',
  promotions: 'Automatic retail schemes (buy one get one, season sales) are reserved for the retail build and not built yet.',
  alterations: 'Alteration tickets for clothing stores are reserved for the retail build (M2) and not built yet.',
};

/** Phrases that would claim something not built (case-insensitive). */
export const DENIED_PHRASES = [
  'AI-powered',
  'franchise',
  'white label',
  'white-label',
  'API access',
  'works offline',
  'offline mode',
  'delivery partner',
  'Swiggy',
  'Zomato',
  'trusted by',
  'bank-grade',
  'uptime',
  'ISO 27001',
  'SOC 2',
] as const;

/** Every claimed module slug. */
export const CLAIMED_SLUGS: ReadonlySet<string> = new Set(MODULE_CLAIMS.map((c) => c.slug));
