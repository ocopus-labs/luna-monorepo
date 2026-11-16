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

/**
 * The parts of the suite a claim belongs to (landing v3 §2.2): six pillars,
 * plus `insights` for dashboards and the assistant. `content/suite.ts` holds
 * their titles and order.
 */
export const PILLARS = ['sell', 'stock', 'accounts', 'customers', 'team', 'branches', 'insights'] as const;
export type Pillar = (typeof PILLARS)[number];

/**
 * `built` ships today and may be shown anywhere. `building` has a written
 * plan but isn't shipped: it renders only inside a labelled "Coming next"
 * block, with no date and no screenshot.
 */
export type ClaimStage = 'built' | 'building';

/** Country codes from `content/regions.ts`. */
export type RegionCode = 'IN' | 'AE' | 'GB' | 'SG' | 'MY' | 'SA';

/** Where a claim sits on the site, what stage it's at and where it's true. */
export interface ClaimMeta {
  readonly pillar: Pillar;
  /** Defaults to `built` (`stageOf`). */
  readonly stage?: ClaimStage;
  /** Countries the claim is true in. Defaults to `['IN']` (`regionsOf`). */
  readonly regions?: readonly RegionCode[];
  /** A screenshot key in `assets/shots/manifest.json`. Never on a `building` claim. */
  readonly screenshot?: string;
}

export interface ModuleClaim extends ClaimMeta {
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
export interface CapabilityClaim extends ClaimMeta {
  readonly id: string;
  readonly label: string;
  readonly shippedIn: readonly string[];
  readonly line: string;
}

export const MODULE_CLAIMS: readonly ModuleClaim[] = [
  { slug: 'pos', pillar: 'sell', shippedIn: [`${T}/pos`], line: 'Dine-in, takeaway and tables on one bill; split by item or by payment method.' },
  { slug: 'orders', pillar: 'sell', shippedIn: [`${T}/orders`], line: 'Every open order in one list, with its table, its items and where it is in the kitchen.' },
  {
    slug: 'kds', pillar: 'sell',
    shippedIn: [`${T}/kitchen-display`],
    line: `Tickets by station; a ticket turns red at ${KDS_THRESHOLDS.criticalMinutes} minutes.`,
  },
  { slug: 'tables', pillar: 'sell', shippedIn: [`${T}/tables`, `${T}/tables/layout`], line: 'A floor plan with seat-accurate tables, coloured by status; merge and transfer.' },
  { slug: 'reservations', pillar: 'sell', shippedIn: [`${T}/tables/reservations`], line: 'Bookings on a timeline, seated straight onto a table.' },
  { slug: 'qr-ordering', pillar: 'sell', shippedIn: ['(store)/order/[slug]', `${T}/tables/qr`], line: 'A QR per table; staff accept every order, and you can let only seated tables order.' },
  {
    slug: 'online-ordering', pillar: 'sell',
    shippedIn: ['(store)/order-online/[slug]', `${T}/settings/online-ordering`],
    line: 'Your own ordering page with no commission: customers order ahead and pay at the counter or online through your gateway.',
  },
  {
    slug: 'online-bookings', pillar: 'sell',
    shippedIn: ['(store)/booking', `${T}/settings/online-bookings`],
    line: 'Guests book a table from your page; the booking lands on the reservations timeline.',
  },
  { slug: 'reviews', pillar: 'customers', shippedIn: [`${T}/reviews`, '(store)/order-online/[slug]/reviews'], line: 'Guests review a visit and rate dishes; you moderate what appears on your public reviews page.' },
  {
    slug: 'guest-page-themes', pillar: 'customers',
    shippedIn: [`${T}/settings/guest-pages`],
    line: 'Your guest page in your colours, with a banner, an announcement and featured dishes.',
  },
  { slug: 'menu', pillar: 'stock', shippedIn: [`${T}/menu`], line: 'Items, categories and modifiers, with bulk import.' },
  { slug: 'inventory', pillar: 'stock', shippedIn: [`${T}/inventory`], line: 'Stock comes off by recipe as you sell.' },
  {
    slug: 'delivery', pillar: 'sell',
    shippedIn: [`${T}/delivery/active`, `${T}/delivery/zones`, `${T}/delivery/drivers`, `${T}/settings/delivery`],
    line: 'Your own delivery: zones and charges, cash-on-delivery rules, a drivers board and a tracking link for the customer.',
  },
  { slug: 'customers', pillar: 'customers', shippedIn: [`${T}/customers`], line: 'Customer phone numbers and emails are encrypted and masked in staff lists.' },
  { slug: 'loyalty', pillar: 'customers', shippedIn: [`${T}/loyalty`], line: 'Points earned on what the customer paid.' },
  { slug: 'coupons', pillar: 'customers', shippedIn: [`${T}/coupons`], line: 'Discount codes for the counter.' },
  { slug: 'campaigns', pillar: 'customers', shippedIn: [`${T}/campaigns`], line: 'Customer segments and email campaigns, with consent per channel.' },
  { slug: 'team', pillar: 'team', shippedIn: [`${T}/team`], line: 'Staff see what they need and no money figures; managers approve voids and refunds.' },
  { slug: 'scheduling', pillar: 'team', shippedIn: [`${T}/team/schedule`, `${T}/team/leave`], line: 'A weekly rota and leave requests.' },
  { slug: 'attendance', pillar: 'team', shippedIn: [`${T}/team/attendance`], line: 'Clock in and out, with shifts a manager can correct.' },
  { slug: 'expenses', pillar: 'accounts', shippedIn: [`${T}/expenses`], line: 'Expenses with approvals.' },
  { slug: 'analytics', pillar: 'insights', shippedIn: [`${T}/dashboard`], line: 'Today against the same day last week.' },
  {
    slug: 'full-analytics', pillar: 'insights',
    shippedIn: [`${T}/dashboard/analytics`, `${T}/dashboard/reports`, `${T}/exports`],
    line: 'Trends, item and staff reports, and exports.',
  },
  {
    slug: 'ai-assistant', pillar: 'insights',
    shippedIn: [`${T}/assistant`],
    line: 'Ask about orders, menu, stock and team in plain words; it asks you before it changes anything.',
  },
  {
    slug: 'daily-summary-email', pillar: 'insights',
    shippedIn: [`${T}/settings/notifications`],
    line: 'Each morning, yesterday’s sales, orders and stock by email, at the time you set.',
  },
  {
    slug: 'daily-summary', pillar: 'insights',
    shippedIn: [`${T}/settings/notifications`],
    line: 'The same morning summary on WhatsApp.',
  },
  {
    slug: 'white-label', pillar: 'customers',
    shippedIn: [`${T}/settings/guest-pages`],
    line: 'No “Powered by” mark on your guest pages, guest emails and receipts: only your brand.',
  },
  {
    slug: 'accounting-integrations', pillar: 'accounts',
    shippedIn: [`${T}/exports`],
    line: 'Export files in the formats accountants use: Tally, Zoho Books, QuickBooks and Xero.',
  },
  {
    slug: 'priority-support', pillar: 'insights',
    shippedIn: [],
    service: true,
    line: 'Priority support on WhatsApp and phone.',
  },
];

export const CAPABILITY_CLAIMS: readonly CapabilityClaim[] = [
  { id: 'waitlist', pillar: 'sell', label: 'Waitlist', shippedIn: [`${T}/waitlist`, `${T}/tables/waitlist`], line: 'A waitlist with quoted waits.' },
  { id: 'cash-drawer', pillar: 'accounts', label: 'Cash drawer', shippedIn: [`${T}/cash-drawer`], line: 'Open and close the drawer; the difference is recorded.' },
  { id: 'gst', pillar: 'accounts', label: 'GST returns', shippedIn: [`${T}/gst`], line: "The month's GST return: B2B, B2CL, B2CS and the HSN/SAC summary." },
  {
    id: 'exports', pillar: 'accounts',
    label: 'Exports',
    shippedIn: [`${T}/exports`],
    line: `Export to CSV on every plan; Tally, Zoho Books, QuickBooks and Xero files on ${tierOf('accounting-integrations')} and above.`,
  },
  { id: 'payments', pillar: 'sell', label: 'Payments', shippedIn: [`${T}/payments`, `${T}/settings`], line: 'Cash, card, UPI or split; connect your own Razorpay or Stripe account.' },
  { id: 'kot', pillar: 'sell', label: 'Kitchen tickets', shippedIn: [`${T}/pos`], line: 'Kitchen order tickets (KOT) print from the browser, sized for 80 mm rolls, on every plan.' },
  { id: 'manager-approval', pillar: 'team', label: 'Manager approval', shippedIn: [`${T}/pos`], line: 'A discount above 20% needs a manager’s PIN on the cashier’s device; every step is logged.' },
  { id: 'kitchen-stations', pillar: 'sell', label: 'Kitchen stations', shippedIn: [`${T}/settings/kitchen-stations`], line: 'Each menu category goes to one station, such as a tandoor, a dosa counter or the bar.' },
  { id: 'ready-to-serve', pillar: 'sell', label: 'Ready to serve', shippedIn: [`${T}/settings/kitchen-stations`, `${T}/menu`], line: 'Items marked ready to serve skip the kitchen ticket and never hold up the order.' },
  { id: 'qr-approval', pillar: 'sell', label: 'QR approvals', shippedIn: [`${T}/orders/(lists)/pending-approval`], line: 'A guest’s QR order waits for staff to accept it before it reaches the kitchen.' },
  { id: 'order-board', pillar: 'sell', label: 'Order board', shippedIn: ['(public)/display/[slug]', `${T}/settings/order-board`], line: 'A screen that shows order numbers as they’re ready for pickup.' },
  { id: 'menu-import', pillar: 'stock', label: 'Menu import', shippedIn: ['(protected)/business/setup'], line: 'Import up to 500 items from a CSV during setup, or start from a menu template.' },
  { id: 'multi-outlet', pillar: 'branches', label: 'Several outlets', shippedIn: ['(protected)/business/setup', `${T}/dashboard`], line: 'One account for several outlets, a switcher between them, and your other outlets’ sales today on the dashboard.' },
  { id: 'purchasing', pillar: 'stock', label: 'Purchasing', shippedIn: [`${T}/inventory/purchase-orders`, `${T}/inventory/suppliers`, `${T}/inventory/wastage`], line: 'Suppliers, purchase orders, receiving and wastage with reasons.' },
  {
    id: 'daily-summary', pillar: 'insights',
    label: 'Daily summary',
    shippedIn: [`${T}/settings/notifications`, '(protected)/dashboard/notifications'],
    line: `Each morning, yesterday’s sales, orders and stock by email on every plan, or on WhatsApp from ${tierOf('daily-summary')}, at the time you set.`,
  },
  { id: 'credit-notes', pillar: 'accounts', label: 'Credit notes', shippedIn: [`${T}/gst`], line: 'Every refund issues a credit note against the original invoice.' },
];

const HQ = '(protected)/franchise/[slug]';

/**
 * The suite claims (landing v3, LP-1): the back office, retail and HQ work
 * the v3 pages need, plus the `building` lines for their "Coming next"
 * boxes. Nothing renders these yet (LP-3 onwards), so adding one changes no
 * page, the pricing table or llms.txt. Each `built` line was checked against
 * the code on 2026-11-05 (tmp-inv/landing-v3-verify.md).
 */
export interface SuiteClaim extends ClaimMeta {
  readonly id: string;
  /** One specific, code-backed line. */
  readonly line: string;
  /** Route directories in apps/web that prove it ships (built claims). */
  readonly shippedIn: readonly string[];
  /** The registry slug that gates it, when one does. */
  readonly slug?: string;
  /**
   * Business types that get it, when narrower than every launch type (the
   * apparel-only work: sizes and colours, salesperson commission). Since
   * 2026-11-05 the ERP lanes are offered to the food types too. A page for
   * restaurants must not show a claim limited to retail.
   */
  readonly onlyFor?: readonly 'retail'[];
  /** `building` only: the written plan it comes from. */
  readonly plan?: string;
}

const RETAIL = ['retail'] as const;

export const SUITE_CLAIMS: readonly SuiteClaim[] = [
  // ── Sell ──
  {
    id: 'returns',
    pillar: 'sell',
    shippedIn: [`${T}/orders/returns`, `${T}/orders/(lists)/returns`],
    line: 'Returns and exchanges against the original bill, refunded or kept as store credit, with a credit note.',
  },
  {
    id: 'retail-till',
    pillar: 'sell',
    onlyFor: RETAIL,
    shippedIn: [`${T}/pos`, `${T}/menu/items`],
    line: 'Sizes and colours on one item, barcode scanning at the till, and line discounts with a salesperson per line.',
  },
  {
    id: 'estimates',
    pillar: 'sell',
    slug: 'estimates',
    shippedIn: [`${T}/orders/estimates`, '(store)/estimate/[token]'],
    line: 'Estimates with their own numbers and a share link the customer opens, turned into a bill at today’s prices.',
  },
  {
    id: 'offline-billing',
    pillar: 'sell',
    shippedIn: [`${T}/settings/offline`, `${T}/orders/(lists)/offline-review`],
    line: 'In the Android and Windows apps, billing and printing carry on without internet and sync when it returns.',
  },
  {
    id: 'lan-hub',
    pillar: 'sell',
    stage: 'building',
    shippedIn: [],
    plan: 'offline-write-brief §10.8–10.9 (LAN-01/02 merged); ships once the Windows installer is code-signed and adds its firewall rule (apps/desktop/README.md)',
    line: 'A PC in the store that keeps every till and the kitchen in step over the shop network.',
  },
  // ── Stock & purchasing ──
  {
    id: 'purchase-bills',
    pillar: 'stock',
    slug: 'purchasing',
    shippedIn: [`${T}/inventory/goods-received`, `${T}/inventory/bills`],
    line: 'Goods received against the purchase order, and purchase bills that record input tax credit.',
  },
  {
    id: 'reorder',
    pillar: 'stock',
    slug: 'inventory-automation',
    shippedIn: [`${T}/inventory/reorder`],
    line: 'Reorder suggestions from min/max levels or sales speed, turned into draft purchase orders by supplier.',
  },
  {
    id: 'transfers',
    pillar: 'stock',
    slug: 'stock-transfers',
    shippedIn: [`${T}/inventory/transfers`, `${T}/inventory/transfers/new`],
    line: 'Transfers between branches and a warehouse, with a delivery challan, or a transfer invoice between GSTINs.',
  },
  {
    id: 'scan-audit',
    pillar: 'stock',
    shippedIn: [`${T}/inventory/counts`, `${T}/inventory/variance`],
    line: 'Stock counts by barcode scan from several devices at once, then a variance review before stock changes.',
  },
  {
    id: 'bulk-import',
    pillar: 'stock',
    shippedIn: [`${T}/settings/import`],
    line: 'Import items, opening stock, suppliers and customers from a spreadsheet: check it, try it, then apply it.',
  },
  {
    id: 'barcode-labels',
    pillar: 'stock',
    shippedIn: [`${T}/settings/price-tags`],
    line: 'Price tags with barcodes, printed for the items you pick.',
  },
  {
    id: 'batch-expiry',
    pillar: 'stock',
    stage: 'building',
    shippedIn: [],
    plan: 'retail-erp-plan §9 RX-74 (batch and expiry per lot, FEFO)',
    line: 'Batch numbers and expiry dates per lot, with the oldest sold first.',
  },
  // ── Accounts & GST ──
  {
    id: 'books',
    pillar: 'accounts',
    slug: 'accounting-ledgers',
    shippedIn: [`${T}/books/accounts`, `${T}/books/profit-and-loss`, `${T}/books/balance-sheet`, `${T}/books/close`],
    line: 'Books kept from your bills, purchases and expenses: chart of accounts, P&L, balance sheet and period close.',
  },
  {
    id: 'receivables',
    pillar: 'accounts',
    shippedIn: [`${T}/receivables`, `${T}/receivables/receipts`],
    line: 'Who owes you and for how long, with payment receipts and reminders by email.',
  },
  {
    id: 'payables',
    pillar: 'accounts',
    slug: 'purchasing',
    shippedIn: [`${T}/inventory/payables`, `${T}/inventory/payables/payments`, `${T}/inventory/purchase-returns`],
    line: 'What you owe each supplier, vendor payments against their bills, and debit notes for goods sent back.',
  },
  {
    id: 'gstr1',
    pillar: 'accounts',
    shippedIn: [`${T}/gst/gstr1`],
    line: 'GSTR-1 prepared from your invoices and credit notes, for you or your accountant to upload.',
  },
  {
    id: 'gstr3b',
    pillar: 'accounts',
    shippedIn: [`${T}/gst/gstr3b`],
    line: 'GSTR-3B figures prepared for the month, for you or your accountant to upload.',
  },
  {
    id: 'gstr2b',
    pillar: 'accounts',
    // Not gated; it matches purchase bills (retail and food types).
    shippedIn: [`${T}/gst/gstr2b`],
    line: 'Your purchase bills matched against GSTR-2B, so missing or mismatched input tax credit shows up.',
  },
  {
    id: 'einvoice',
    pillar: 'accounts',
    slug: 'einvoice',
    shippedIn: [`${T}/gst/einvoice`, `${T}/gst/eway-bill`],
    line: 'E-invoice and e-way bill bulk files prepared for the government portals; you upload them and bring the IRN back.',
  },
  // ── Customers ──
  {
    id: 'store-credit',
    pillar: 'customers',
    shippedIn: [`${T}/stored-value`, `${T}/orders/returns`],
    line: 'Gift vouchers and store credit, spent at the till like cash.',
  },
  {
    id: 'promotions',
    pillar: 'customers',
    slug: 'promotions',
    shippedIn: [`${T}/settings/promotions`],
    line: 'Automatic offers such as buy one get one or a season sale, priced at the till.',
  },
  {
    id: 'whatsapp-sms-campaigns',
    pillar: 'customers',
    stage: 'building',
    shippedIn: [],
    plan: 'super-app-plan S4 (CRM growth); waits on DLT registration and Meta template approval',
    line: 'Campaigns on WhatsApp and SMS, to customers who agreed.',
  },
  // ── Team ──
  {
    id: 'commission',
    pillar: 'team',
    onlyFor: RETAIL,
    shippedIn: [`${T}/dashboard/reports/salespeople`],
    line: 'Sales and commission per salesperson, with commission taken back when goods are returned.',
  },
  {
    id: 'payroll',
    pillar: 'team',
    stage: 'building',
    shippedIn: [],
    plan: 'super-app-plan S5 (payroll lite)',
    line: 'Payroll from attendance: salaries, advances and payslips.',
  },
  // ── Branches & HQ ──
  {
    id: 'hq-catalog',
    pillar: 'branches',
    slug: 'franchise',
    shippedIn: [`${HQ}/catalog`, `${HQ}/catalog/policy`, `${HQ}/catalog/publish`],
    line: 'One brand catalog published to every branch, with the prices each branch may change.',
  },
  {
    id: 'hq-purchasing',
    pillar: 'branches',
    slug: 'franchise',
    shippedIn: [`${HQ}/purchasing`, `${HQ}/suppliers`, `${HQ}/replenish`],
    line: 'Central purchasing from one supplier list, and replenishment of branches from the warehouse.',
  },
  {
    id: 'hq-compare',
    pillar: 'branches',
    slug: 'franchise',
    shippedIn: [`${HQ}/compare`, `${HQ}/pnl`, `${HQ}/balance-sheet`],
    line: 'Branch sales, P&L and balance sheet side by side.',
  },
  {
    id: 'hq-outlets',
    pillar: 'branches',
    slug: 'franchise',
    shippedIn: [`${HQ}/outlets`, `${HQ}/stock`, `${HQ}/transfers`, `${HQ}/promotions`],
    line: 'Every outlet’s stock, transfers and promotions in one HQ view; a partner sees only their own outlets.',
  },
  // ── Insights and the assistant (PRD 20 demo items, AIN-FR-06/10/14/15) ──
  {
    id: 'ai-briefing',
    pillar: 'insights',
    stage: 'building',
    shippedIn: [],
    plan: 'docs/frontend/prd/20-ai-native.md AIN-FR-10; yc-research/current-state §3 item 3',
    line: 'A short morning briefing of what needs you today.',
  },
  {
    id: 'ai-photo-to-draft',
    pillar: 'insights',
    stage: 'building',
    shippedIn: [],
    plan: 'docs/frontend/prd/20-ai-native.md AIN-FR-06/14; yc-research/current-state §3 item 2',
    line: 'A supplier bill or a menu from a photo, as a draft you check before it’s saved.',
  },
  {
    id: 'ai-reorder-drafts',
    pillar: 'insights',
    stage: 'building',
    shippedIn: [],
    plan: 'docs/frontend/prd/20-ai-native.md AIN-FR-15; yc-research/current-state §3 item 4',
    line: 'Reorder drafts with the reason for each line, waiting for your approval.',
  },
];

/** Every claim on the site, in one list (for pillar and stage checks). */
export const ALL_CLAIMS: readonly (ModuleClaim | CapabilityClaim | SuiteClaim)[] = [...MODULE_CLAIMS, ...CAPABILITY_CLAIMS, ...SUITE_CLAIMS];

export const stageOf = (c: ClaimMeta): ClaimStage => c.stage ?? 'built';
export const regionsOf = (c: ClaimMeta): readonly RegionCode[] => c.regions ?? ['IN'];
export const claimKey = (c: ModuleClaim | CapabilityClaim | SuiteClaim): string => ('id' in c ? c.id : c.slug);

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
export const DENIED_SLUGS = ['appointments', 'services', 'memberships', 'classes', 'custom-domain'] as const;

/**
 * Registry features that ship but aren't claimed on the site yet, each with
 * the reason. With MODULE_CLAIMS and DENIED_SLUGS this covers the whole
 * registry: a feature added to the registry fails test/pricing-claims.test.ts
 * until someone decides which list it belongs to, so the pricing table can't
 * silently fall behind the plans again.
 */
export const UNCLAIMED: Readonly<Record<string, string>> = {
  // Not on the pricing table yet. The built ones are claimed in SUITE_CLAIMS
  // for the v3 pages and join the table with the pricing rework (LP-7).
  'lan-hub':
    'The outlet hub is merged (LAN-01/02) but not shippable until the Windows installer is code-signed and adds its firewall rule; SUITE_CLAIMS lists it as building.',
  'inventory-automation': 'Reorder suggestions to draft purchase orders ship (RX-47, Inventory › Reorder); claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  api: 'API keys are on Enterprise, but no launch business type offers the module yet, so the Enterprise row says “priced with you” instead.',
  franchise: 'HQ ships (F1, RX-34..43, RX-52: brand catalog, central purchasing, compare, branch P&L); claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  // Retail + ERP lanes (retail-erp-plan §6): built, offered to retail and
  // (2026-11-05) the food types; alterations stay retail-only.
  purchasing: 'Goods receipts, purchase bills with ITC, debit notes and payables ship (RX-04..07) for retail and food types; claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  'stock-transfers': 'Branch, central kitchen and warehouse transfers with challans and transfer invoices ship (RX-09..11) for retail and food types; claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  'accounting-ledgers':
    'Books (chart of accounts, P&L, balance sheet, period close) ship since RX-30/RX-45 for retail, food types and warehouses; claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  einvoice: 'E-invoice and e-way bill bulk files ship (RX-24/25) for retail and food types, uploaded by hand; claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  promotions: 'Automatic offers ship (RX-21/22, Settings › Promotions) for retail and food types; claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  alterations: 'Alteration tickets ship (RX-49, Operations › Alterations) for retail only (tailoring); not claimed until the fashion page (LP-5) exists.',
  estimates: 'Estimates with a share link ship (RX-70) for retail, services and food types (catering quotes); claimed in SUITE_CLAIMS, pricing row waits for LP-7.',
  // Pricing v4 (PV4-1): registry splits and moves. The pricing page and its
  // claims are rewritten in PV4-8, after the plan rows (PV4-2).
  'simple-stock': 'Pricing v4 split of inventory (stock levels and low-stock alerts on Starter, Free for retail); the pricing page is rewritten in PV4-8.',
  'loyalty-lite': 'Pricing v4 stamp card + points tier; reserved until the stamp engine ships (PV4-7), so it is never claimed before then.',
  company: 'Pricing v4 company tools for one owner on Growth (HQ, transfers, central purchasing); the pricing page is rewritten in PV4-8.',
  'day-close': 'The day close (Z report) on every plan (PD-31); the pricing page lists it when PV4-8 rewrites the table.',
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
  // Landing v3 §13: never on the site.
  'AI-native',
  'agentic',
  'autopilot',
  'files your GST',
  'GSP',
] as const;

/** Every claimed module slug. */
export const CLAIMED_SLUGS: ReadonlySet<string> = new Set(MODULE_CLAIMS.map((c) => c.slug));
