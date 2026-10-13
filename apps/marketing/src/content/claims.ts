import { KDS_THRESHOLDS } from '@ocopus/domain';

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

export interface ModuleClaim {
  /** `FEATURE_REGISTRY` slug. */
  readonly slug: string;
  /** Route directories in apps/web that prove it ships. */
  readonly shippedIn: readonly string[];
  /** One specific, code-backed line. */
  readonly line: string;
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
  { slug: 'menu', shippedIn: [`${T}/menu`], line: 'Items, categories and modifiers, with bulk import.' },
  { slug: 'inventory', shippedIn: [`${T}/inventory`], line: 'Stock comes off by recipe as you sell.' },
  { slug: 'customers', shippedIn: [`${T}/customers`], line: 'Customer phone numbers and emails are encrypted and masked in staff lists.' },
  { slug: 'loyalty', shippedIn: [`${T}/loyalty`], line: 'Points earned on what the customer paid.' },
  { slug: 'coupons', shippedIn: [`${T}/coupons`], line: 'Discount codes for the counter.' },
  { slug: 'campaigns', shippedIn: [`${T}/campaigns`], line: 'Customer segments and email campaigns, with consent per channel.' },
  { slug: 'team', shippedIn: [`${T}/team`], line: 'Staff see what they need and no money figures; managers approve voids and refunds.' },
  { slug: 'scheduling', shippedIn: [`${T}/team/schedule`, `${T}/team/leave`], line: 'A weekly rota and leave requests.' },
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
];

export const CAPABILITY_CLAIMS: readonly CapabilityClaim[] = [
  { id: 'waitlist', label: 'Waitlist', shippedIn: [`${T}/waitlist`, `${T}/tables/waitlist`], line: 'A waitlist with quoted waits.' },
  { id: 'cash-drawer', label: 'Cash drawer', shippedIn: [`${T}/cash-drawer`], line: 'Open and close the drawer; the difference is recorded.' },
  { id: 'gst', label: 'GST returns', shippedIn: [`${T}/gst`], line: "The month's GST return: B2B, B2CL, B2CS and the HSN/SAC summary." },
  { id: 'exports', label: 'Exports', shippedIn: [`${T}/exports`], line: 'Export to CSV or Tally.' },
  { id: 'payments', label: 'Payments', shippedIn: [`${T}/payments`, `${T}/settings`], line: 'Cash, card, UPI or split; connect your own Razorpay or Stripe account.' },
  { id: 'kot', label: 'Kitchen tickets', shippedIn: [`${T}/pos`], line: 'Kitchen order tickets (KOT) print from the browser, sized for 80 mm rolls, on every plan.' },
  { id: 'manager-approval', label: 'Manager approval', shippedIn: [`${T}/pos`], line: 'A discount above 20% needs a manager’s PIN on the cashier’s device; every step is logged.' },
  { id: 'kitchen-stations', label: 'Kitchen stations', shippedIn: [`${T}/settings/kitchen-stations`], line: 'Each menu category goes to one station, such as a tandoor, a dosa counter or the bar.' },
  { id: 'ready-to-serve', label: 'Ready to serve', shippedIn: [`${T}/settings/kitchen-stations`, `${T}/menu`], line: 'Items marked ready to serve skip the kitchen ticket and never hold up the order.' },
  { id: 'qr-approval', label: 'QR approvals', shippedIn: [`${T}/orders/(lists)/pending-approval`], line: 'A guest’s QR order waits for staff to accept it before it reaches the kitchen.' },
  { id: 'online-ordering', label: 'Online ordering', shippedIn: ['(store)/order-online/[slug]', `${T}/settings/online-ordering`], line: 'Your own takeaway ordering page: pickup only, paid at the counter or online through your gateway.' },
  { id: 'order-board', label: 'Order board', shippedIn: ['(public)/display/[slug]', `${T}/settings/order-board`], line: 'A screen that shows order numbers as they’re ready for pickup.' },
  { id: 'menu-import', label: 'Menu import', shippedIn: ['(protected)/business/setup'], line: 'Import up to 500 items from a CSV during setup, or start from a menu template.' },
  { id: 'multi-outlet', label: 'Several outlets', shippedIn: ['(protected)/business/setup', `${T}/dashboard`], line: 'One account for several outlets, a switcher between them, and your other outlets’ sales today on the dashboard.' },
  { id: 'attendance', label: 'Attendance', shippedIn: [`${T}/team/attendance`], line: 'Clock in and out, with shifts a manager can correct.' },
  { id: 'purchasing', label: 'Purchasing', shippedIn: [`${T}/inventory/purchase-orders`, `${T}/inventory/suppliers`, `${T}/inventory/wastage`], line: 'Suppliers, purchase orders, receiving and wastage with reasons.' },
  {
    id: 'daily-summary',
    label: 'Daily summary',
    shippedIn: [`${T}/settings/notifications`, '(protected)/dashboard/notifications'],
    line: 'Each morning, yesterday’s sales, orders and stock on WhatsApp or by email, at the time you set.',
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
export const DENIED_SLUGS = [
  'delivery',
  'api',
  'white-label',
  'appointments',
  'services',
  'memberships',
  'classes',
] as const;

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
