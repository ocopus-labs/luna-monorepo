import { isWarehouse, WAREHOUSE_DEFAULT_EXTRAS, WAREHOUSE_FEATURES } from './business-kinds';

/**
 * Plan tiers, lowest first: FREE < STARTER < GROWTH < PRO < ENTERPRISE
 * (plans v2, `pricing-research/RECOMMENDATION.md`).
 */
export type FeatureTier = 'FREE' | 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

export interface FeatureDefinition {
  slug: string;
  labels: Partial<Record<string, string>> & { default: string };
  description: string;
  icon: string;
  routes: string[];
  sidebarGroup: string;
  minimumTier: FeatureTier;
  dependsOn?: string[];
  /**
   * One of the Free plan's module picks (plans v2): the feature's own tier is
   * STARTER, but a business on FREE may switch on up to `FREE_PICK_LIMIT` of
   * these. The first picks in `enabledFeatures` order are the granted ones.
   */
  freePick?: boolean;
  /**
   * Granted by the plan alone, with no toggle (plans v2: full analytics on
   * GROWTH). Never in a type's `availableFeatures`, never in
   * `enabledFeatures`; the guard checks the tier only.
   */
  planOnly?: boolean;
  /**
   * A toggle the plan decides on at request time (pricing v3: online
   * ordering, online bookings, reviews). Below its tier it may stay in
   * `enabledFeatures` (online ordering and reviews are default extras for
   * food types): the guard and `featureGranted` refuse it there, but the
   * expiry trim and the grace check leave it switched on, so an upgrade
   * lights it up without the owner turning it on again. Switching it on
   * still needs the tier (`enableFeature`). Never set with `planOnly`.
   */
  planDecides?: boolean;
  /**
   * `false`: in the registry so tiers, plan rows and grants can name it, but
   * nothing is built behind it yet (`custom-domain` until D2). Plan cards and
   * Settings › Features don't list it. Absent = backed.
   */
  backed?: boolean;
  /**
   * Older toggles that already switch this feature on (RX-01, retail-ERP
   * plan §6). `purchasing` split out of `inventory`: a business that had
   * `inventory` on keeps purchase orders without a migration or a second
   * toggle. Read through `featureSwitchedOn`, by FeatureAccessGuard and
   * `can()` alike. The plan check still uses this feature's own tier.
   */
  coveredBy?: string[];
  /**
   * Pricing v4 (`tmp-inv/pricing-v4/DECISIONS.md` #6): a lower tier for some
   * business types. `simple-stock` is FREE for retail (stock is the product
   * for a shop) and STARTER for everyone else. Only ever **lowers** the
   * tier: a value above `minimumTier` is ignored (`minimumTierFor`), so an
   * override can never take a feature away. Read through `minimumTierFor`;
   * callers that don't know the type fall back to `minimumTier` (fail closed).
   */
  minimumTierByType?: Partial<Record<string, FeatureTier>>;
}

export const FEATURE_REGISTRY: FeatureDefinition[] = [
  // Universal core (FREE)
  {
    slug: 'pos',
    labels: { default: 'POS' },
    description: 'Point of sale terminal',
    icon: 'CreditCard',
    routes: ['/pos', '/pos/new-order', '/pos/transactions'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'orders',
    labels: {
      default: 'Orders',
      salon: 'Appointments',
      spa: 'Appointments',
      clinic: 'Appointments',
      gym: 'Memberships',
    },
    description: 'Order management',
    icon: 'ClipboardList',
    routes: [
      '/orders',
      '/orders/pending',
      '/orders/completed',
      '/orders/history',
    ],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'customers',
    labels: { default: 'Customers', gym: 'Members', clinic: 'Patients' },
    description: 'Customer database',
    icon: 'Contact',
    routes: ['/customers'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },

  // Type-specific core (FREE)
  {
    slug: 'tables',
    labels: { default: 'Tables', cafe: 'Seating' },
    description: 'Table and floor plan management',
    icon: 'Table2',
    routes: ['/tables', '/tables/layout', '/tables/reservations'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'menu',
    labels: { default: 'Menu', retail: 'Catalog', gym: 'Products' },
    description: 'Menu and catalog management',
    icon: 'UtensilsCrossed',
    routes: ['/menu', '/menu/items', '/menu/categories', '/menu/modifiers'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'appointments',
    labels: { default: 'Appointments' },
    description: 'Appointment scheduling and management',
    icon: 'Calendar',
    routes: ['/appointments'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'services',
    labels: { default: 'Services' },
    description: 'Service catalog and pricing',
    icon: 'Scissors',
    routes: ['/services'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'memberships',
    labels: { default: 'Memberships' },
    description: 'Membership plans and tracking',
    icon: 'BadgeCheck',
    routes: ['/memberships'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'classes',
    labels: { default: 'Classes' },
    description: 'Class scheduling and attendance',
    icon: 'Dumbbell',
    routes: ['/classes'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },

  // Extras. Tiers follow the pricing v3 ladder (pricing-v3/PLANS.md):
  // STARTER (QR and online ordering, bookings, reviews, guest page themes,
  // the three Free picks, scheduling), GROWTH (inventory, loyalty, KDS,
  // delivery, attendance, the assistant taster), PRO (campaigns, branding
  // removal, LAN hub, accounting integrations, inventory automation, priority
  // support), ENTERPRISE (API, franchise, custom domain). Free-tier extras (tables, menu, team) are
  // unlimited on every plan; only the `freePick` ones count against Free's 2.
  {
    slug: 'reservations',
    labels: { default: 'Reservations', cafe: 'Bookings' },
    description: 'Table reservation system',
    icon: 'CalendarCheck',
    routes: ['/tables/reservations'],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    freePick: true,
    dependsOn: ['tables'],
  },
  {
    slug: 'qr-ordering',
    labels: { default: 'QR Ordering' },
    description: 'Scan-to-order for dine-in customers',
    icon: 'QrCode',
    routes: ['/qr-ordering'],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    dependsOn: ['tables'],
  },
  {
    // Online pickup ordering on the business's guest page (pricing v3 §1.1).
    // A toggle the plan decides: default-on for food types, so the owner
    // never has to find it; only STARTER and up are granted it.
    slug: 'online-ordering',
    labels: { default: 'Online ordering' },
    description: 'Pickup orders from your guest page, with no commission',
    icon: 'ShoppingBag',
    routes: [],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    dependsOn: ['menu'],
    planDecides: true,
  },
  {
    // Guest table bookings from the guest page. Not the token tracker,
    // cancel or .ics of a booking already made: those keep working.
    slug: 'online-bookings',
    labels: { default: 'Online bookings' },
    description: 'Guests book a table from your guest page',
    icon: 'CalendarPlus',
    routes: [],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    dependsOn: ['reservations'],
    planDecides: true,
  },
  {
    // Guest reviews (visit, dish, booking), the public reviews page and
    // moderation. Delivery feedback rides `delivery`.
    slug: 'reviews',
    labels: { default: 'Reviews' },
    description: 'Guest reviews, dish ratings, a public reviews page and moderation',
    icon: 'Star',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    planDecides: true,
  },
  {
    // The guest page beyond basic identity (logo, cover, hours, about,
    // contact, social links): palette, banner, announcement, featured row,
    // menu link.
    slug: 'guest-page-themes',
    labels: { default: 'Guest page themes' },
    description: 'Theme, banner, announcement and featured items on your guest page',
    icon: 'Paintbrush',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    planOnly: true,
  },
  {
    // Full inventory (pricing v4): recipes, counts, wastage, prep and
    // purchase orders on GROWTH. Stock levels and low-stock alerts on their
    // own are `simple-stock` (STARTER; FREE for retail), which this covers.
    slug: 'inventory',
    labels: { default: 'Inventory', retail: 'Stock' },
    description: 'Recipes, stock counts, wastage, prep and purchase orders',
    icon: 'Package',
    routes: ['/inventory', '/inventory/stock', '/inventory/suppliers', '/settings/inventory'],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
  },
  {
    // Pricing v4 (OPTIONS §1 Q2/Q3, DECISIONS #5/#6): stock levels, stock
    // movements and low-stock alerts, without recipes, counts, prep or
    // purchase orders (those stay `inventory`, GROWTH). The Inventory › Stock
    // API is gated on this slug; `inventory` covers it, so every business
    // with inventory on keeps its stock screens without a second toggle.
    slug: 'simple-stock',
    labels: { default: 'Simple stock', retail: 'Stock levels' },
    description: 'Stock levels, stock in and out, and low-stock alerts',
    icon: 'Package',
    routes: ['/inventory', '/inventory/stock'],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    minimumTierByType: { retail: 'FREE' },
    coveredBy: ['inventory'],
  },
  {
    slug: 'expenses',
    labels: { default: 'Expenses' },
    description: 'Expense tracking and reports',
    icon: 'DollarSign',
    // Day · Month · Range · Approvals (finance-brief D1). The old daily /
    // monthly / reports paths 308 to their new homes.
    routes: [
      '/expenses',
      '/expenses/month',
      '/expenses/range',
      '/expenses/approvals',
      '/expenses/daily',
      '/expenses/monthly',
      '/expenses/reports',
    ],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    freePick: true,
  },
  {
    // Full loyalty (pricing v4): tiers, referrals and the whole programme on
    // GROWTH. The stamp card + points preset is `loyalty-lite` (STARTER).
    slug: 'loyalty',
    labels: { default: 'Loyalty' },
    description: 'Customer loyalty program',
    icon: 'Heart',
    routes: ['/loyalty', '/settings/loyalty'],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
  },
  {
    // Pricing v4 (DECISIONS #5): a stamp card and points, no tiers or
    // referrals. Reserved for PV4-7, which builds the stamp engine and the
    // preset, gates the points endpoints on this slug and flips `backed`.
    // `loyalty` covers it, so a business running loyalty today keeps it.
    slug: 'loyalty-lite',
    labels: { default: 'Stamp card and points', retail: 'Points and stamp card' },
    description: 'A stamp card and points for your regulars',
    icon: 'Heart',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    coveredBy: ['loyalty'],
    backed: false,
  },
  {
    slug: 'coupons',
    labels: { default: 'Coupons' },
    description: 'Discount codes for the till and online checkout',
    icon: 'TicketPercent',
    routes: ['/coupons'],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    freePick: true,
  },
  {
    slug: 'campaigns',
    labels: { default: 'Campaigns' },
    description: 'Customer segments and email campaigns',
    icon: 'Megaphone',
    routes: ['/campaigns'],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
  },
  {
    slug: 'team',
    labels: { default: 'Team' },
    description: 'Staff management and permissions',
    icon: 'Users',
    routes: ['/team'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'analytics',
    labels: { default: 'Analytics' },
    // Core for every type (analytics-brief Q35, BE-ANA-17): it can't be
    // switched off; what it shows follows the other features.
    description: 'Home dashboard and today’s sales',
    icon: 'BarChart3',
    routes: ['/dashboard/analytics', '/dashboard/reports'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    // The day close (Z report, CQ-21): sales, tenders, drawers and tax for
    // one business day. Basic cash control, so every plan has it, Free
    // included (owner decision PD-31, pricing v4). Plan-only with no toggle,
    // so it never depends on another switch or a higher plan.
    slug: 'day-close',
    labels: { default: 'Day close (Z report)' },
    description: 'Sales, payments, cash drawers and tax for the day, ready to print',
    icon: 'Receipt',
    routes: ['/dashboard/reports/day-close'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
    planOnly: true,
  },
  {
    // Full analytics (plans v2): trends, breakdowns, heatmap, staff and item
    // reports, exports and the report builder. Plan-only: there is no toggle,
    // the GROWTH tier grants it. The home dashboard (`analytics`) stays Free.
    slug: 'full-analytics',
    labels: { default: 'Full analytics' },
    description: 'Trends, breakdowns, heatmap, report builder and exports',
    icon: 'BarChart3',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    planOnly: true,
  },
  {
    // The owner's daily summary on WhatsApp (restroiq-gaps-brief §1, WA-07,
    // D-WA-2). Plan-only: STARTER and up send it on WhatsApp.
    slug: 'daily-summary',
    labels: { default: 'Daily summary on WhatsApp' },
    description: "Yesterday's sales, orders and stock on WhatsApp every morning",
    icon: 'MessageCircle',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    planOnly: true,
  },
  {
    // The same summary by email, on every plan (D-WA-2): Free gets this one.
    // Gates the Settings › Notifications routes; WhatsApp needs `daily-summary`.
    slug: 'daily-summary-email',
    labels: { default: 'Daily summary by email' },
    description: "Yesterday's sales, orders and stock by email every morning",
    icon: 'Mail',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
    planOnly: true,
  },
  {
    slug: 'delivery',
    labels: { default: 'Delivery' },
    description: 'Delivery order management and dispatch',
    icon: 'Truck',
    routes: ['/delivery'],
    sidebarGroup: 'operations',
    minimumTier: 'GROWTH',
  },
  {
    slug: 'scheduling',
    labels: { default: 'Scheduling' },
    description: 'Staff shift scheduling and rota',
    icon: 'CalendarClock',
    routes: ['/team/schedule', '/team/leave'],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    dependsOn: ['team'],
  },
  {
    // Clock in/out and overtime (pricing v3: GROWTH). Rotas and leave stay
    // `scheduling` (STARTER).
    slug: 'attendance',
    labels: { default: 'Attendance' },
    description: 'Clock in and out, with overtime',
    icon: 'Clock',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    dependsOn: ['team'],
    planOnly: true,
  },

  // KOT (kitchen tickets) is part of the POS and stays on Free. The
  // screen-based kitchen display is STARTER since pricing v4 (DECISIONS #5),
  // with one kitchen screen (station) there and unlimited from GROWTH
  // (`KDS_SCREEN_LIMITS`).
  {
    slug: 'kds',
    labels: { default: 'Kitchen Display' },
    description: 'Kitchen display system for order routing',
    icon: 'Monitor',
    routes: [
      '/kitchen-display',
      '/kitchen-display/orders',
      '/kitchen-display/status',
    ],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
  },

  {
    // The conversational assistant. GROWTH rather than FREE because every
    // message costs the platform provider tokens (pricing v3, PLANS §10):
    // Growth gets a 50-message taster and Pro 1,000. The plan row's
    // `aiMessagesPerPeriod` does the limiting, not the tier. It reaches
    // across every module the operator's role can touch.
    slug: 'ai-assistant',
    labels: { default: 'Assistant' },
    description: 'Ask about orders, menu, stock and team, and act with confirmation',
    // The `@ocopus/ui` registry name (Solar chat-round-dots), not a Lucide
    // name: the assistant never uses sparkle/star iconography (brief §4.1).
    icon: 'assistant',
    routes: ['/assistant'],
    sidebarGroup: 'operations',
    minimumTier: 'GROWTH',
  },

  // PRO tier (pricing v3): automate, own the brand, never stop.
  {
    // Removing the "Powered by Luna" mark from guest pages, guest emails and
    // receipts (pricing v3 §1.2: moved down from ENTERPRISE). The guest
    // projection reads it (`StorefrontPlan.poweredByRemovable`, P4).
    slug: 'white-label',
    labels: { default: 'Remove "Powered by Luna"' },
    description: 'No Luna mark on your guest pages, guest emails and receipts',
    icon: 'Palette',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    planOnly: true,
  },
  {
    // The outlet LAN hub with failover (LAN-01/02): designating a hub and
    // the hub's key/replica endpoints. A till's own offline selling is not
    // this; it stays on every plan.
    slug: 'lan-hub',
    labels: { default: 'Outlet hub' },
    description: 'Every till keeps selling and syncing on the shop Wi-Fi when the internet drops',
    icon: 'Router',
    routes: [],
    sidebarGroup: 'operations',
    minimumTier: 'PRO',
    dependsOn: ['pos'],
    planOnly: true,
  },
  {
    // Tally, Zoho Books, QuickBooks and Xero export files. The generic CSV
    // export stays on every plan.
    slug: 'accounting-integrations',
    labels: { default: 'Accounting integrations' },
    description: 'Tally, Zoho Books, QuickBooks and Xero export files',
    icon: 'FileSpreadsheet',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    planOnly: true,
  },
  {
    // Auto-reorder rules and forecast/reorder suggestions.
    slug: 'inventory-automation',
    labels: { default: 'Inventory automation' },
    description: 'Auto-reorder rules and reorder suggestions',
    icon: 'RefreshCw',
    // RX-47: Inventory › Reorder (min/max, velocity, warehouse or supplier).
    routes: ['/inventory/reorder'],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    dependsOn: ['inventory'],
    planOnly: true,
  },
  {
    // Nothing is enforced: shown on the plan cards and in Settings › Billing,
    // and read by the support tooling. The reply target isn't decided yet
    // (PLANS §10), so no copy promises one.
    slug: 'priority-support',
    labels: { default: 'Priority support' },
    description: 'Priority support on WhatsApp and phone',
    icon: 'LifeBuoy',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    planOnly: true,
  },

  // ENTERPRISE tier
  {
    slug: 'api',
    labels: { default: 'API Access' },
    description: 'External API access and integrations',
    icon: 'Code',
    routes: ['/settings/api-keys'],
    sidebarGroup: 'management',
    minimumTier: 'ENTERPRISE',
  },
  {
    // Franchise networks (pricing v4, DECISIONS #7/#13): HQ over outlets
    // owned by other people (franchisees), join codes, cross-owner reports.
    // A same-owner company gets HQ from `company` (GROWTH) instead; outlet
    // coverage (`franchise-coverage.ts`) decides which one an outlet needs.
    slug: 'franchise',
    labels: { default: 'Franchise network' },
    description: 'HQ over franchisee outlets owned by other people, with join codes',
    icon: 'Building2',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'ENTERPRISE',
    planOnly: true,
  },
  {
    // Pricing v4 (DECISIONS #7): the company tools for locations one owner
    // runs: HQ, stock transfers, the warehouse, central purchasing and the
    // brand catalogue. Plan-only; an outlet is covered by it only when it is
    // a company outlet of its brand (`franchise_relation` company and its
    // owner a franchise owner of that brand). Franchisee outlets still need
    // `franchise` (ENTERPRISE).
    slug: 'company',
    labels: { default: 'Company tools', retail: 'Head office and branches' },
    description:
      'HQ, stock transfers, warehouse, central purchasing and one catalogue for the locations you own',
    icon: 'Building2',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    planOnly: true,
  },
  {
    // The guest pages on the business's own domain (D2). Not built yet.
    slug: 'custom-domain',
    labels: { default: 'Custom domain' },
    description: 'Your guest pages on your own domain',
    icon: 'Globe',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'ENTERPRISE',
    planOnly: true,
    backed: false,
  },

  // Retail + ERP (retail-erp-plan §6 RX-01, tiers per §8 Q8). Reserved here so
  // the parallel lanes don't fight over this file. All `backed: false` until
  // the lane PR that builds the screen and endpoints flips it: an unbuilt
  // toggle is never listed or switched on. Offered to retail and (2026-11-05,
  // `FOOD_BACK_OFFICE`) the food types; `alterations` stays retail-only.
  {
    // Lane A (RX-02..07): suppliers v2, PO v2, GRN, purchase bills, debit
    // notes, vendor payments and payables. `inventory` covers it, so the
    // purchase orders every inventory business has today stay reachable.
    slug: 'purchasing',
    labels: { default: 'Purchasing' },
    description: 'Purchase orders, goods received, supplier bills and payables',
    icon: 'Truck',
    routes: [
      '/inventory/goods-received',
      '/inventory/bills',
      '/inventory/purchase-returns',
      '/inventory/payables',
    ],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    dependsOn: ['inventory'],
    coveredBy: ['inventory'],
    // RX-04 shipped goods receipts (`…/goods-receipts`, Inventory › Goods
    // received) and RX-05 purchase bills (`…/purchase-bills`, Inventory ›
    // Bills), RX-06 purchase returns / debit notes (`…/purchase-returns`,
    // Inventory › Returns) and RX-07 vendor payments and payables
    // (`…/vendor-payments`, `…/payables`, Inventory › Payables), gated on
    // this slug; PO routes stay on `inventory`.
    backed: true,
  },
  {
    // Lane S (RX-08..12): branch and warehouse transfers, challans. GROWTH
    // since pricing v4 (DECISIONS #7), with `company`; the service also
    // requires both outlets to be covered (RX-36 `outletCoverage`: a company
    // outlet on GROWTH+, a franchisee outlet on ENTERPRISE), since the
    // coverage features are plan-only and can't be a toggle dependency.
    slug: 'stock-transfers',
    labels: { default: 'Stock transfers', retail: 'Branch transfers' },
    description: 'Move stock between branches and the warehouse, with challans',
    icon: 'ArrowLeftRight',
    routes: ['/inventory/transfers'],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    dependsOn: ['inventory'],
    // RX-09 shipped the API, RX-10 the screens (Inventory › Transfers and
    // the "Other branches" stock popover).
    backed: true,
  },
  {
    // Lane E (RX-28..33): chart of accounts, journal, day book, trial
    // balance, P&L, receivables, deep Tally export.
    slug: 'accounting-ledgers',
    labels: { default: 'Books' },
    // Receivables join the line when RX-31 ships them.
    description: 'Day book, ledgers, trial balance, profit and loss, period lock',
    icon: 'BookOpen',
    routes: ['/books'],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    // RX-28 shipped the journal and API, RX-30 the screens (Finance › Books).
    backed: true,
  },
  {
    // Lane D (RX-24/25): e-invoice IRN and e-way bill by manual bulk upload
    // (the approved plan: no GSP for now; usage billing later). GST
    // invoices, credit notes and GSTR exports are never gated.
    slug: 'einvoice',
    labels: { default: 'E-invoice and e-way bill' },
    description: 'IRP and e-way bill upload files, with IRN and signed QR imported back',
    icon: 'FileCheck',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
    // RX-24 shipped the e-invoice screen (Finance › GST › E-invoice).
    backed: true,
  },
  {
    // Lane T (RX-21/22): automatic schemes (BxGy, % off, N for X, bill
    // tiers), priced on the till and offline.
    slug: 'promotions',
    labels: { default: 'Promotions' },
    description: 'Automatic offers such as buy one get one and season sales',
    icon: 'Tag',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    // RX-21 shipped the engine and Settings › Promotions.
    backed: true,
  },
  {
    // Lane T (RX-49, M2): alteration tickets on an order line.
    slug: 'alterations',
    labels: { default: 'Alterations' },
    description: 'Tailoring tickets with a tailor, due date and status',
    icon: 'Ruler',
    routes: ['/alterations'],
    sidebarGroup: 'operations',
    // §8 tiers: Growth, beside promotions and purchasing.
    minimumTier: 'GROWTH',
    // RX-49 shipped the tickets, the board (Operations › Alterations), the
    // till and order-detail entry points and the ready notice.
    backed: true,
  },
  {
    // Lane T (RX-70, M2b, §9 K4): estimates / quotations with their own
    // number series, a share link and conversion to an order (repriced).
    // Offered to retail, the services verticals, `other` and (2026-11-05) the
    // food types, for catering and banquet quotes. Off until the owner turns
    // it on.
    slug: 'estimates',
    labels: { default: 'Estimates' },
    description:
      'Quotations with their own numbers, a share link and one-tap conversion to a bill',
    icon: 'FileText',
    routes: ['/orders/estimates'],
    sidebarGroup: 'operations',
    // Small shops quote too (Khazana has it on every paid plan).
    minimumTier: 'STARTER',
    backed: true,
  },
];

// ── Business Type Configs ──────────────────────────────────────────────

export interface BusinessTypeConfig {
  coreFeatures: string[];
  availableFeatures: string[];
  defaultExtras: string[];
  /**
   * Free-plan module picks (plans v2): how many `freePick` features a FREE
   * business may switch on. 2 for every type (`FREE_PICK_LIMIT`; a test
   * keeps them equal). Free-tier extras (tables, menu, team) don't count.
   */
  freeExtraSlots: number;
}

/**
 * The ERP back office every food type is offered (user decision 2026-11-05):
 * the same slugs retail has, less `alterations` (tailoring tickets). Each is a
 * toggle at its own tier; none is a default extra. A restaurant's central
 * kitchen is a `warehouse` of its type, so it gets the transfer, purchasing
 * and books slugs through `WAREHOUSE_FEATURES` as a retail warehouse does.
 */
export const FOOD_BACK_OFFICE: readonly string[] = [
  'purchasing',
  'stock-transfers',
  'accounting-ledgers',
  'einvoice',
  'promotions',
  // Catering and banquet quotes.
  'estimates',
];

/**
 * Which features each vertical may turn on.
 *
 * A slug in `FEATURE_REGISTRY` is **not** enough on its own: `getAvailableFeatures`
 * intersects the registry with the entry here, so a feature missing from this map
 * can never be listed in Settings → Features and `enableFeature` rejects it with
 * "not available for <type> businesses". That is how `ai-assistant` shipped in B2
 * unreachable — registered, tier-gated, and absent from every vertical, which made
 * `@RequireBusinessFeature('ai-assistant')` a permanent 403 for every business.
 *
 * `ai-assistant` is listed for every type on purpose. It is not a vertical feature:
 * it reaches whatever modules the operator's role already grants, through the
 * generic resource names in `business-adapter.ts`, so there is no business type it
 * does not apply to. It stays out of `defaultExtras` because it is a paid tier
 * (GROWTH since pricing v3) and every message costs provider tokens — opt-in,
 * not on by default.
 *
 * `online-ordering` and `reviews` are default extras for restaurant, cafe and
 * food truck although they are STARTER (pricing v3 §1.3): they are
 * `planDecides` toggles, so they sit switched on, the plan decides at the gate,
 * and the expiry trim never strips them.
 */
export const BUSINESS_TYPE_CONFIGS: Record<string, BusinessTypeConfig> = {
  restaurant: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      'menu',
      'kds',
      'reservations',
      'inventory',
      'simple-stock',
      'expenses',
      'loyalty',
      'loyalty-lite',
      'qr-ordering',
      'team',
      'delivery',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // Guest channels (pricing v3): STARTER, decided by the plan.
      'online-ordering',
      'online-bookings',
      'reviews',
      // Back office (user decision 2026-11-05): the books, purchase bills and
      // payables, transfers (outlets and a central kitchen), e-invoice / EWB
      // files, promotions and estimates (catering quotes) are offered to every
      // food type as to retail. Tiers unchanged; each stays a toggle.
      // `alterations` stays retail-only (tailoring).
      ...FOOD_BACK_OFFICE,
    ],
    defaultExtras: ['tables', 'menu', 'online-ordering', 'reviews'],
    freeExtraSlots: 2,
  },
  cafe: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      // The registry labels this 'Bookings' for cafes (see the `reservations`
      // entry) but the slug was never offered here, so the override described a
      // screen no cafe could open. Cafes already get `tables`, which is the
      // dependency reservations declares.
      'reservations',
      'qr-ordering',
      'menu',
      // Every food vertical sends tickets to a kitchen or a bar, so the
      // kitchen display is offered to all of them, not only restaurants.
      'kds',
      'inventory',
      'simple-stock',
      'expenses',
      'loyalty',
      'loyalty-lite',
      'team',
      'delivery',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // Guest channels (pricing v3): STARTER, decided by the plan.
      'online-ordering',
      'online-bookings',
      'reviews',
      // Back office (user decision 2026-11-05): the books, purchase bills and
      // payables, transfers (outlets and a central kitchen), e-invoice / EWB
      // files, promotions and estimates (catering quotes) are offered to every
      // food type as to retail. Tiers unchanged; each stays a toggle.
      // `alterations` stays retail-only (tailoring).
      ...FOOD_BACK_OFFICE,
    ],
    defaultExtras: ['menu', 'online-ordering', 'reviews'],
    freeExtraSlots: 2,
  },
  bar: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      // Dine-in follows the enabled features, not the type (PRD 05 TBL-FR-01):
      // every food vertical may turn on bookings and QR ordering.
      'reservations',
      'qr-ordering',
      'menu',
      'kds',
      'inventory',
      'simple-stock',
      'expenses',
      'loyalty',
      'loyalty-lite',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // Guest channels (pricing v3): STARTER, decided by the plan.
      'online-ordering',
      'online-bookings',
      'reviews',
      // Back office (user decision 2026-11-05): the books, purchase bills and
      // payables, transfers (outlets and a central kitchen), e-invoice / EWB
      // files, promotions and estimates (catering quotes) are offered to every
      // food type as to retail. Tiers unchanged; each stays a toggle.
      // `alterations` stays retail-only (tailoring).
      ...FOOD_BACK_OFFICE,
    ],
    defaultExtras: ['tables', 'menu'],
    freeExtraSlots: 2,
  },
  salon: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'simple-stock',
      'loyalty',
      'loyalty-lite',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // RX-70: estimates / quotations.
      'estimates',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 2,
  },
  spa: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'simple-stock',
      'loyalty',
      'loyalty-lite',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // RX-70: estimates / quotations.
      'estimates',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 2,
  },
  gym: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'memberships',
      'classes',
      // Labelled 'Products' for this vertical. Memberships and classes are what
      // a gym sells by subscription; the counter still rings up drinks, supple-
      // ments and merch, and `pos`/`orders` are core here with nothing behind
      // them otherwise. Offered, not default — the recurring side is the
      // primary sale, so it keeps the default slots.
      'menu',
      'inventory',
      'simple-stock',
      'loyalty',
      'loyalty-lite',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['memberships', 'classes'],
    freeExtraSlots: 2,
  },
  clinic: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'simple-stock',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // RX-70: estimates / quotations.
      'estimates',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 2,
  },
  food_truck: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      // Offered, not default: most trucks have no seating, but one with a
      // few tables gets the whole dine-in surface (PRD 05 TBL-FR-01, Q55).
      'tables',
      'reservations',
      'qr-ordering',
      'menu',
      'kds',
      'inventory',
      'simple-stock',
      'expenses',
      'delivery',
      'ai-assistant',
      'coupons',
      'campaigns',
      // Guest channels (pricing v3): STARTER, decided by the plan.
      'online-ordering',
      'online-bookings',
      'reviews',
      // Back office (user decision 2026-11-05): the books, purchase bills and
      // payables, transfers (outlets and a central kitchen), e-invoice / EWB
      // files, promotions and estimates (catering quotes) are offered to every
      // food type as to retail. Tiers unchanged; each stays a toggle.
      // `alterations` stays retail-only (tailoring).
      ...FOOD_BACK_OFFICE,
    ],
    defaultExtras: ['menu', 'online-ordering', 'reviews'],
    freeExtraSlots: 2,
  },
  // `menu` is this vertical's product catalog — the registry already carries a
  // `retail: 'Catalog'` label override for it (see the `menu` entry above), but
  // the slug was in neither list here, so the override was dead config and a
  // retail store could not reach a catalog at all: Settings -> Features never
  // offered it, and `/menu` 403'd on a slug the vertical could not enable.
  // It is a default extra because a POS with no catalog has nothing to sell;
  // the two free slots fit `inventory` + `menu` exactly.
  retail: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'menu',
      'inventory',
      'simple-stock',
      'loyalty',
      'loyalty-lite',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // Retail + ERP (RX-01); unbacked until each lane ships.
      'purchasing',
      'stock-transfers',
      'accounting-ledgers',
      'einvoice',
      'promotions',
      'alterations',
      // RX-70: estimates / quotations.
      'estimates',
    ],
    defaultExtras: ['inventory', 'menu'],
    freeExtraSlots: 2,
  },
  // `other` is a type onboarding actually offers, so it needs a real entry.
  // Without one it fell through to `DEFAULT_CONFIG` below and worked by
  // accident — which meant the feature set for a type users can pick was
  // defined by a fallback nobody would think to look at.
  other: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      // Offered, not default: `other` is the catch-all, so what it sells is
      // unknown — but every vertical must be *able* to reach a catalog, or its
      // POS has nothing to ring up. Defaults stay empty on purpose.
      'menu',
      'inventory',
      'simple-stock',
      'expenses',
      'loyalty',
      'loyalty-lite',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
      // RX-70: estimates / quotations.
      'estimates',
    ],
    defaultExtras: [],
    freeExtraSlots: 2,
  },
};

/**
 * Fallback for a `Restaurant.type` that is not in `BUSINESS_TYPES` — only
 * reachable for rows written before a type was renamed or retired, since the
 * create DTO rejects unknown types. Every *current* type has its own entry
 * above, and `business-types.spec.ts` fails if one goes missing, so nothing
 * live should ever land here.
 */
const DEFAULT_CONFIG: BusinessTypeConfig = {
  coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
  availableFeatures: [
    'inventory',
    'simple-stock',
    'expenses',
    'team',
    'ai-assistant',
  ],
  defaultExtras: [],
  freeExtraSlots: 2,
};


// ── Tiers and plans ────────────────────────────────────────────────────

/** Plan tiers, lowest first. */
export const FEATURE_TIERS = [
  'FREE',
  'STARTER',
  'GROWTH',
  'PRO',
  'ENTERPRISE',
] as const;

/** Rank of each tier. Use `tierRank` for an untrusted string. */
export const TIER_ORDER: Readonly<Record<FeatureTier, number>> = {
  FREE: 0,
  STARTER: 1,
  GROWTH: 2,
  PRO: 3,
  ENTERPRISE: 4,
};

/** Display names of the tiers ("Growth"). */
export const TIER_LABELS: Readonly<Record<FeatureTier, string>> = {
  FREE: 'Free',
  STARTER: 'Starter',
  GROWTH: 'Growth',
  PRO: 'Pro',
  ENTERPRISE: 'Enterprise',
};

/** Rank of a tier string; unknown (or missing) ranks as FREE (fail closed). */
export function tierRank(tier: string | null | undefined): number {
  if (!tier) return 0;
  return TIER_ORDER[tier.toUpperCase() as FeatureTier] ?? 0;
}

/** True when `tier` is `minimum` or above. */
export function tierAtLeast(
  tier: string | null | undefined,
  minimum: FeatureTier,
): boolean {
  return tierRank(tier) >= TIER_ORDER[minimum];
}

/**
 * How many `freePick` modules a business on FREE may switch on (plans v2:
 * 2 of coupons, reservations, expenses).
 */
export const FREE_PICK_LIMIT = 2;

/** The registry's Free-plan picks, in registry order. */
export const FREE_PICK_SLUGS: readonly string[] = FEATURE_REGISTRY.filter(
  (f) => f.freePick,
).map((f) => f.slug);

/**
 * The picks a FREE business is granted: the first `FREE_PICK_LIMIT` pick
 * slugs in `enabledFeatures` order (append order, so the oldest choices win
 * after a downgrade leaves more than two on).
 */
export function grantedFreePicks(
  enabledFeatures: readonly string[],
  limit: number = FREE_PICK_LIMIT,
): string[] {
  const out: string[] = [];
  for (const slug of enabledFeatures) {
    if (out.length >= limit) break;
    if (FREE_PICK_SLUGS.includes(slug) && !out.includes(slug)) out.push(slug);
  }
  return out;
}

// ── Per-business grants (pricing v3 §2.2) ─────────────────────────────

/** Where a `BusinessFeatureGrant` came from. */
export const FEATURE_GRANT_SOURCES = ['grandfather', 'comp', 'addon'] as const;
export type FeatureGrantSource = (typeof FEATURE_GRANT_SOURCES)[number];

/**
 * A grant slug that names a whole tier: `tier:PRO` is "Pro, with Pro's limits,
 * until the grant ends" (the 6-month comp). Any other grant slug is one
 * registry feature. `resolveEntitlement` folds a tier grant into the resolved
 * tier, so every tier reader (guard, toggles, trim, `can()`, plan limits)
 * honours it without knowing grants exist; feature grants ride next to the
 * tier as `grants` and are honoured by `featureGranted`.
 */
export const TIER_GRANT_PREFIX = 'tier:';

/** `tier:PRO` for a tier. */
export function tierGrantSlug(tier: FeatureTier): string {
  return `${TIER_GRANT_PREFIX}${tier}`;
}

/** The tier a `tier:<TIER>` grant slug names; null for a feature slug. */
export function grantSlugTier(slug: string): FeatureTier | null {
  if (!slug.startsWith(TIER_GRANT_PREFIX)) return null;
  const tier = slug.slice(TIER_GRANT_PREFIX.length) as FeatureTier;
  return (FEATURE_TIERS as readonly string[]).includes(tier) ? tier : null;
}

/** The highest tier among `tier:` grants; null when there is none. */
export function highestGrantedTier(
  grants: readonly string[] | null | undefined,
): FeatureTier | null {
  let best: FeatureTier | null = null;
  for (const slug of grants ?? []) {
    const tier = grantSlugTier(slug);
    if (tier && (!best || TIER_ORDER[tier] > TIER_ORDER[best])) best = tier;
  }
  return best;
}

/** `tier` raised by any `tier:` grant (never lowered). */
export function tierWithGrants(
  tier: string | null | undefined,
  grants: readonly string[] | null | undefined,
): FeatureTier {
  const base: FeatureTier = FEATURE_TIERS[tierRank(tier)];
  const granted = highestGrantedTier(grants);
  return granted && TIER_ORDER[granted] > TIER_ORDER[base] ? granted : base;
}

/**
 * Whether a slug may be granted: a registry feature, or a paid tier
 * (`tier:STARTER` … `tier:ENTERPRISE`; `tier:FREE` grants nothing).
 */
export function isValidGrantSlug(slug: string): boolean {
  const tier = grantSlugTier(slug);
  if (tier) return tier !== 'FREE';
  return !slug.startsWith(TIER_GRANT_PREFIX) && isValidFeature(slug);
}

/**
 * Whether the plan grants a registry feature: **a plan grants, a toggle
 * enables** (D7). The tier must reach the feature's `minimumTier`, except
 * that on FREE an enabled `freePick` feature within the first
 * `FREE_PICK_LIMIT` picks is granted. Pass `enabledFeatures` to evaluate
 * picks; without it a pick on FREE is not granted. Unknown slug: false.
 *
 * `grants` are the business's live per-business grants (pricing v3 §2.2): a
 * feature slug grants that feature, a `tier:<TIER>` slug raises the tier.
 *
 * The API's FeatureAccessGuard, the feature toggles, the expiry trim and the
 * web's `can()` all answer through this, so they can't disagree.
 */
export function featureGranted(
  tier: string | null | undefined,
  slug: string,
  enabledFeatures?: readonly string[],
  grants?: readonly string[],
): boolean {
  return featureGrantedFor(tier, slug, { enabledFeatures, grants });
}

/** What `featureGrantedFor` reads beside the tier. */
export interface FeatureGrantContext {
  /** The business's toggles, for the Free picks. */
  readonly enabledFeatures?: readonly string[];
  /** Live per-business grants (feature slugs and `tier:<TIER>`). */
  readonly grants?: readonly string[];
  /** The business type, for the per-type tiers (`minimumTierByType`). */
  readonly businessType?: string | null;
}

/**
 * `featureGranted` with the business type (pricing v4): the rule the API's
 * FeatureAccessGuard, the toggles, `planFeaturesForTier` and the web all
 * apply. Without a type the feature's own tier applies (fail closed).
 */
export function featureGrantedFor(
  tier: string | null | undefined,
  slug: string,
  ctx: FeatureGrantContext = {},
): boolean {
  const def = FEATURE_REGISTRY.find((f) => f.slug === slug);
  if (!def) return false;
  if (grantedByGrant(def, ctx.grants)) return true;
  const effective = tierWithGrants(tier, ctx.grants);
  if (tierAtLeast(effective, minimumTierFor(def, ctx.businessType))) return true;
  return grantedAsFreePick(def, effective, ctx.enabledFeatures);
}

/**
 * A feature grant names the feature, or (pricing v4) the full feature that
 * covers it: an `inventory` grant keeps the stock screens (`simple-stock`).
 */
function grantedByGrant(
  def: FeatureDefinition,
  grants: readonly string[] | undefined,
): boolean {
  if (!grants?.length) return false;
  return [def.slug, ...(def.coveredBy ?? [])].some((s) => grants.includes(s));
}

/** On FREE, an enabled `freePick` feature within the first picks. */
function grantedAsFreePick(
  def: FeatureDefinition,
  effective: FeatureTier,
  enabledFeatures: readonly string[] | undefined,
): boolean {
  if (!def.freePick || !enabledFeatures) return false;
  if (tierRank(effective) !== 0) return false;
  return grantedFreePicks(enabledFeatures).includes(def.slug);
}

/**
 * Every registry feature the plan grants, by slug: the tier, plus the Free
 * picks among the enabled features, plus the business's grants
 * (`featureGranted`, the rule the API's FeatureAccessGuard applies). This is
 * `CapabilityContext.planFeatures`, so the web's business context and the
 * API's capability endpoint build the same context from the same inputs.
 * `businessType` applies the registry's per-type tiers (`minimumTierByType`).
 */
export function planFeaturesForTier(
  tier: FeatureTier,
  enabledFeatures: readonly string[] = [],
  grants: readonly string[] = [],
  businessType?: string | null,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const f of FEATURE_REGISTRY)
    out[f.slug] = featureGrantedFor(tier, f.slug, { enabledFeatures, grants, businessType });
  return out;
}

/**
 * The tier a feature needs for a business type (pricing v4,
 * `minimumTierByType`): the per-type override when it is **lower** than the
 * feature's own `minimumTier`, else `minimumTier`. Without a type (a caller
 * that doesn't know it) the feature's own tier: fail closed.
 */
export function minimumTierFor(
  feature: Pick<FeatureDefinition, 'minimumTier' | 'minimumTierByType'> | string,
  businessType?: string | null,
): FeatureTier {
  const def = typeof feature === 'string' ? getFeatureBySlug(feature) : feature;
  if (!def) return 'ENTERPRISE';
  const override = businessType ? def.minimumTierByType?.[businessType] : undefined;
  return override && TIER_ORDER[override] < TIER_ORDER[def.minimumTier]
    ? override
    : def.minimumTier;
}

/**
 * Kitchen screens (kitchen stations) a tier may run (pricing v4,
 * DECISIONS #5: one kitchen screen on Starter, unlimited from Growth).
 * -1 = unlimited; 0 = the kitchen display isn't on the plan at all.
 */
export const KDS_SCREEN_LIMITS: Readonly<Record<FeatureTier, number>> = {
  FREE: 0,
  STARTER: 1,
  GROWTH: -1,
  PRO: -1,
  ENTERPRISE: -1,
};

/**
 * Kitchen screens a (grant-raised) tier may run; -1 unlimited. A `kds`
 * feature grant on a tier with none lends Starter's one screen (L3), so a
 * granted kitchen display is never a display with no screen.
 */
export function kdsScreenLimit(
  tier: string | null | undefined,
  grants?: readonly string[] | null,
): number {
  const limit = KDS_SCREEN_LIMITS[tierWithGrants(tier, grants)];
  if (limit === 0 && grants?.includes('kds')) return KDS_SCREEN_LIMITS.STARTER;
  return limit;
}

/**
 * `SubscriptionPlan.slug` → tier. A plan version (`pro-v2`, D22) or a
 * retired row (`pro-v1`) has its family's tier. An unknown slug is FREE
 * (fail closed), the same rule `BusinessService.getBusinessTier` applies.
 */
export const PLAN_SLUG_TIERS: Readonly<Record<string, FeatureTier>> = {
  free: 'FREE',
  starter: 'STARTER',
  growth: 'GROWTH',
  pro: 'PRO',
  enterprise: 'ENTERPRISE',
};

/**
 * Display labels for the keys of a plan's `features` map
 * (`SubscriptionPlan.features`, the keys `@RequireFeature` checks). A string
 * value is a level (`analytics: 'basic' | 'advanced'`).
 */
export const PLAN_FEATURE_LABELS: Readonly<Record<string, string>> = {
  kitchenDisplay: 'Kitchen display',
  analytics: 'Analytics',
  inventory: 'Inventory',
  expenses: 'Expenses',
  api: 'API access',
  whiteLabel: 'Remove "Powered by Luna"',
  onlineOrdering: 'Online ordering',
  reviews: 'Reviews',
  lanHub: 'Outlet hub',
  accountingIntegrations: 'Accounting integrations',
  prioritySupport: 'Priority support',
  franchise: 'Franchise and HQ',
};

/**
 * The boolean plan-feature display keys (`PlanFeaturesDto`, `@RequireFeature`)
 * and the registry slug each one reads. `analytics` is a level, not a slug,
 * so it isn't here.
 */
export const PLAN_FEATURE_SLUGS: Readonly<Record<string, string>> = {
  kitchenDisplay: 'kds',
  inventory: 'inventory',
  expenses: 'expenses',
  api: 'api',
  whiteLabel: 'white-label',
  onlineOrdering: 'online-ordering',
  reviews: 'reviews',
  lanHub: 'lan-hub',
  accountingIntegrations: 'accounting-integrations',
  prioritySupport: 'priority-support',
  franchise: 'franchise',
};

/** "Advanced analytics", "Kitchen display"; null for an off or unknown feature. */
export function planFeatureLabel(key: string, value: boolean | string): string | null {
  const label = PLAN_FEATURE_LABELS[key];
  if (!label || value === false || value === '') return null;
  if (typeof value === 'string') {
    return `${value.charAt(0).toUpperCase()}${value.slice(1)} ${label.toLowerCase()}`;
  }
  return label;
}

/** A plan slug's family: `pro-v2` → `pro`. */
export function planSlugFamily(planSlug: string): string {
  return planSlug.replace(/-v\d+$/, '');
}

export function planSlugToTier(planSlug: string | null | undefined): FeatureTier {
  if (!planSlug) return 'FREE';
  return PLAN_SLUG_TIERS[planSlug] ?? PLAN_SLUG_TIERS[planSlugFamily(planSlug)] ?? 'FREE';
}

// ── Helper Functions ───────────────────────────────────────────────────

const warehouseConfigs = new Map<string, BusinessTypeConfig>();

/**
 * A warehouse's view of its type (RX-08): only `WAREHOUSE_FEATURES`, the
 * type's own offer still intersected, plus the catalog and stock defaults.
 */
function warehouseConfig(businessType: string, base: BusinessTypeConfig): BusinessTypeConfig {
  const cached = warehouseConfigs.get(businessType);
  if (cached) return cached;
  const allowed = (f: string) => WAREHOUSE_FEATURES.includes(f);
  const offered = new Set([...base.coreFeatures, ...base.availableFeatures]);
  const config: BusinessTypeConfig = {
    coreFeatures: base.coreFeatures.filter(allowed),
    availableFeatures: base.availableFeatures.filter(allowed),
    defaultExtras: [
      ...new Set([
        ...base.defaultExtras.filter(allowed),
        ...WAREHOUSE_DEFAULT_EXTRAS.filter((f) => offered.has(f)),
      ]),
    ].filter((f) => !base.coreFeatures.includes(f)),
    freeExtraSlots: base.freeExtraSlots,
  };
  warehouseConfigs.set(businessType, config);
  return config;
}

/**
 * The features a business of `businessType` may have. `businessKind`
 * (RX-08) narrows it for a warehouse; omitted or `store` = the type's own.
 */
export function getFeatureTypeConfig(
  businessType: string,
  businessKind?: string | null,
): BusinessTypeConfig {
  const base = BUSINESS_TYPE_CONFIGS[businessType] || DEFAULT_CONFIG;
  return isWarehouse(businessKind) ? warehouseConfig(businessType, base) : base;
}

export function getCoreFeatures(
  businessType: string,
  businessKind?: string | null,
): string[] {
  return getFeatureTypeConfig(businessType, businessKind).coreFeatures;
}

export function getDefaultFeatures(
  businessType: string,
  businessKind?: string | null,
): string[] {
  const config = getFeatureTypeConfig(businessType, businessKind);
  return [...config.coreFeatures, ...config.defaultExtras];
}

export function getAvailableFeatures(
  tier: string,
  businessType: string,
  grants: readonly string[] = [],
  businessKind?: string | null,
): FeatureDefinition[] {
  const config = getFeatureTypeConfig(businessType, businessKind);
  const allSlugs = new Set([
    ...config.coreFeatures,
    ...config.availableFeatures,
  ]);
  const effective = tierWithGrants(tier, grants);
  const free = tierRank(effective) === 0;

  // What the tier can switch on: its own features, the picks on FREE, and
  // the features granted to this business (pricing v3 §2.2).
  // An unbuilt feature (`backed: false`) is never offered as a toggle.
  return FEATURE_REGISTRY.filter(
    (f) =>
      allSlugs.has(f.slug) &&
      f.backed !== false &&
      (tierAtLeast(effective, minimumTierFor(f, businessType)) ||
        (free && !!f.freePick) ||
        grants.includes(f.slug) ||
        !!f.coveredBy?.some((alias) => grants.includes(alias))),
  );
}

/**
 * Whether the business's toggles switch `slug` on: its own slug, or one of
 * its `coveredBy` aliases (`inventory` covers `purchasing`). Toggle only:
 * plan-only features and the plan check are the caller's.
 */
export function featureSwitchedOn(
  slug: string,
  enabledFeatures: readonly string[],
): boolean {
  if (enabledFeatures.includes(slug)) return true;
  const def = getFeatureBySlug(slug);
  return !!def?.coveredBy?.some((alias) => enabledFeatures.includes(alias));
}

export function isValidFeature(slug: string): boolean {
  return FEATURE_REGISTRY.some((f) => f.slug === slug);
}

export function getFeatureBySlug(slug: string): FeatureDefinition | undefined {
  return FEATURE_REGISTRY.find((f) => f.slug === slug);
}

export function getFeatureLabel(slug: string, businessType: string): string {
  const feature = getFeatureBySlug(slug);
  if (!feature) return slug;
  return feature.labels[businessType] || feature.labels.default;
}

export function getDependents(slug: string): string[] {
  return FEATURE_REGISTRY.filter((f) => f.dependsOn?.includes(slug)).map(
    (f) => f.slug,
  );
}

export function getDependencies(slug: string): string[] {
  return getFeatureBySlug(slug)?.dependsOn ?? [];
}

// Backward compat — old code uses `key` and `getFeatureByKey`
export const getFeatureByKey = getFeatureBySlug;
