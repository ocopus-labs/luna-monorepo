/**
 * Module boundary rules for apps/api (BND-1, foundations plan §1 and §6).
 *
 * Enforced as a ratchet by scripts/boundaries.mjs (BND-2):
 * `pnpm --filter api boundaries` fails on a violation that is NOT in
 * `.dependency-cruiser-known-violations.json`, on a deep module import in any
 * file changed against the base ref (even a baselined one), on a stale
 * baseline, and if the baseline grew. The baseline may only shrink: after
 * removing violations run `pnpm --filter api boundaries:ratchet` and commit
 * the smaller file. See docs/CODEBASE-GUIDE.md "Module layers and boundary lint".
 *
 * Layers (a module may import its own layer and the layers above it):
 *   platform        tenancy, identity, billing of the SaaS itself, infra,
 *                   messaging, devices/sync, compliance. Vertical-neutral.
 *   commerce        selling anything: catalog, orders, payments, tax,
 *                   inventory, customers, loyalty, reports. Vertical-neutral.
 *   pack-restaurant restaurant-only features.
 *   pack-salon      salon-only features.
 * platform and commerce must not import any pack; a pack must not import
 * another pack. (platform -> commerce imports are not policed yet.)
 *
 * Every directory under src/modules/ must appear in exactly one list below;
 * the config throws on load otherwise, so a new module cannot slip in
 * unclassified.
 *
 * Spec and e2e files are NOT cruised at all (see options.exclude): tests may
 * reach into internals and wire packs together on purpose. Only production
 * code under src/ is checked.
 */
const fs = require('node:fs');
const path = require('node:path');

const LAYERS = {
  platform: [
    'account',
    'admin', // super-admin console
    'agent', // AI assistant runtime
    'ai',
    'announcement',
    'audit-integrity',
    'auth',
    'business', // the tenant itself, feature registry, business types
    'capabilities',
    'customer-auth', // end-customer identity (EndCustomer), not a sale
    'desktop', // desktop app updates
    'device',
    'franchise',
    'guest-notify', // guest messaging channels and preferences
    'health',
    'mail',
    'maintenance',
    'mcp',
    'media',
    'notification',
    'onboarding',
    'platform-invoice', // our invoices to tenants, not tenant sales
    'prisma',
    'privacy-request',
    'product-analytics', // PostHog, not business reporting
    'push',
    'retention',
    'schedule', // staff shift scheduling; generic staff domain
    'search', // global search across domains
    'security-incident',
    'subscription',
    'sync', // offline outbox transport; domain reducers live in packages/domain
    'sync-state',
    'team',
    'telemetry',
  ],
  commerce: [
    'accounting',
    'alteration', // RX-49: tailoring tickets on sale lines (retail offers it)
    'bulk-import', // RX-16: spreadsheet import of items, stock, suppliers, customers
    'analytics', // business reporting over orders/payments
    'cash-drawer',
    'catalog', // relational catalog rows + CatalogScope (CAT-1..)
    'commission', // RX-20: salespeople earn in every vertical (was pack-salon)
    'coupon',
    'customer',
    'customer-order', // guest/online checkout; vertical-neutral cart
    'daily-summary', // owner sales digest
    'estimate', // RX-70: estimates / quotations, converted to orders
    'expense',
    'inventory',
    'ledger', // RX-28: chart of accounts, journal, books
    'loyalty',
    'manager-approval', // approvals for order actions (void, discount)
    'menu', // the catalog; still menu-shaped until CAT-*
    'offline', // offline grants and settings for selling while offline
    'order',
    'promotion', // RX-21: schemes (outlet + brand HQ)
    'payment',
    'payment-credentials',
    'product-suggestion', // scan a barcode, get product details for the catalog (Open Food Facts)
    'purchase-order',
    'receipt',
    'receivables', // RX-31: customer credit, receipts, ageing
    'replenishment', // RX-47 reorder levels + drafts (restaurants reorder too)
    'returns', // ORD-4 line returns
    'review',
    'stored-value', // RX-48: store credit wallets and gift vouchers
    'storefront',
    'tax',
  ],
  'pack-restaurant': [
    'aggregator',
    'delivery', // restaurant delivery dispatch today; may move to commerce later
    'floor-plan',
    'kitchen-station',
    'qr', // table QR ordering
    'reservation',
    'service-request',
    'table',
    'waitlist',
  ],
  'pack-salon': ['appointment', 'online-booking', 'resource'],
};

const PACKS = ['pack-restaurant', 'pack-salon'];

// Every module directory must be classified exactly once.
(() => {
  const modulesDir = path.join(__dirname, 'src', 'modules');
  const onDisk = fs
    .readdirSync(modulesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const listed = Object.values(LAYERS).flat();
  const dupes = listed.filter((m, i) => listed.indexOf(m) !== i);
  const missing = onDisk.filter((m) => !listed.includes(m));
  const stale = listed.filter((m) => !onDisk.includes(m));
  if (dupes.length || missing.length || stale.length) {
    throw new Error(
      `.dependency-cruiser.cjs: module classification out of date. ` +
        `Unclassified: [${missing.join(', ')}]; listed but missing: [${stale.join(', ')}]; ` +
        `listed twice: [${dupes.join(', ')}]. Add each module under src/modules/ to exactly one layer.`,
    );
  }
})();

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Path regex for files inside any of the given modules. */
const inModules = (mods) => `^src/modules/(${mods.map(escape).join('|')})/`;

const layerRules = [
  {
    name: 'core-imports-pack',
    comment:
      'platform/commerce code must not depend on a vertical pack. Move the shared piece into commerce, ' +
      'or invert it: emit an event / define a hook in core and let the pack implement it.',
    severity: 'error',
    from: { path: inModules([...LAYERS.platform, ...LAYERS.commerce]) },
    to: { path: inModules(PACKS.flatMap((p) => LAYERS[p])) },
  },
  ...PACKS.map((pack) => ({
    name: `${pack}-imports-other-pack`,
    comment: `${pack} must not depend on another pack; share through commerce/platform instead.`,
    severity: 'error',
    from: { path: inModules(LAYERS[pack]) },
    to: { path: inModules(PACKS.filter((p) => p !== pack).flatMap((p) => LAYERS[p])) },
  })),
];

const deepImportRules = [
  {
    name: 'no-deep-module-import',
    comment:
      "Import another module through its barrel only: 'src/modules/<x>' (index.ts), " +
      "not 'src/modules/<x>/<file>'. Export what you need from <x>/index.ts.",
    severity: 'error',
    from: { path: '^src/modules/([^/]+)/' },
    to: {
      path: '^src/modules/[^/]+/.+',
      pathNot: ['^src/modules/$1/', '^src/modules/[^/]+/index\\.ts$'],
    },
  },
  {
    name: 'no-deep-module-import-from-shared',
    comment:
      "Code outside src/modules (lib, app, email, openapi) must import a module through its barrel " +
      "'src/modules/<x>' only.",
    severity: 'error',
    from: { path: '^src/', pathNot: '^src/modules/' },
    to: {
      path: '^src/modules/[^/]+/.+',
      pathNot: '^src/modules/[^/]+/index\\.ts$',
    },
  },
];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [...layerRules, ...deepImportRules],
  options: {
    // Production code only; specs/e2e are deliberately not checked.
    includeOnly: '^src/',
    exclude: { path: '(\\.spec|\\.e2e-spec|\\.test)\\.ts$|^src/metadata\\.ts$' },
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.js', '.json'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};

// The layer lists, for src/app-packs.spec.ts (BND-3: the boot packs must be
// these pack layers). Non-enumerable so dependency-cruiser's config schema
// never sees an extra key.
Object.defineProperty(module.exports, 'LAYERS', { value: LAYERS, enumerable: false });
