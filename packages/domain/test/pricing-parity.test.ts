// FND-0a pricing-parity net (tmp-inv/foundations-plan.md §1). One corpus,
// four pricers that must agree:
//
//   (a) the API's own `priceSubmittedLines` wrapper
//       (apps/api/src/modules/order/order-line-pricing.ts: the 400
//       `ORDER_ITEM_INVALID` shape the POS create / quote / add-items use),
//   (b) the domain `priceSubmittedLines` (what devices run),
//   (c) the offline reducer (`applyCommand` of an `order.create`),
//   (d) the committed QuickJS hub bundle (apps/desktop/src-tauri/src/hub/
//       hub-runtime.js), run as a plain script like the Rust hub embeds it.
//
// Plus the order-level price the server would put on a till order (the
// `priceOrder` composition `OrderService.createOrder` uses: lines from (a),
// per-line tax from `lineTaxInfo`, the business's service charge on dine-in)
// against the reducer's and the hub's order pricing, under a flat-tax kit and
// GST (intra-state CGST/SGST and inter-state IGST).
//
// Corpus: every onboarding template (apps/api/src/modules/menu/config/
// menu-templates.ts), the seed menu (apps/api/prisma/seed.ts, read from its
// source), and a hand-built contract menu with sizes, add-ons, spice levels,
// library modifier groups, combos, unavailable items/options, stale prices
// and unknown items.
//
// The goldens freeze TODAY's outputs (per-line GST rounding is statutory: a
// change here is a regression, never a "fix"). They live under the
// `pricingParity` key of fixtures/hub-runtime-parity.json (the Rust hub reads
// only `menu`/`kit`/`commands`/`steps`). Regenerate deliberately with
// UPDATE_PRICING_PARITY=1.
//
// Known, intended differences, frozen per case rather than hidden:
// - Offline captures sell what the kitchen may already have made: the reducer
//   prices with `allowUnavailable` and ignores the submitted `basePrice`, so
//   an unavailable item, a combo with an 86'd component, an unavailable
//   option, a stale item price or a missing group minimum that the API
//   refuses (400) is priced offline from the menu.
// - A line the reducer cannot price at all (unknown item/option, stale option
//   price, duplicate, group maximum) leaves the reducer state unchanged; the
//   hub then still shows the kitchen the order, priced from the payload
//   (`capturedUnitPrices`, else `basePrice`): `hub.fallback` in the golden.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  activePromotions,
  applyCommand,
  createHubRuntime,
  hubApply,
  hubMenuProjection,
  hubOrderDto,
  isOrderItemInvalidError,
  lineTaxInfo,
  orderPromotionHints,
  priceOrder,
  pricingPromotionRules,
  priceSubmittedLines,
  reducerContextFrom,
  toPricingLines,
  withTaxRules,
  type LocalOrder,
  type OfflineCommand,
  type PricedLine,
  type PricingMenu,
  type ReducerContext,
  type ReducerPricingKit,
  type SubmittedLine,
} from '../src';
import {
  MENU_TEMPLATES,
  RETAIL_TEMPLATE_KEYS,
} from '../../../apps/api/src/modules/menu/config/menu-templates';
// @ts-expect-error -- a plain .mjs build script without types
import { OUT } from '../scripts/build-hub-runtime.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, 'fixtures/hub-runtime-parity.json');
const API_ROOT = resolve(here, '../../../apps/api');
const UPDATE = process.env.UPDATE_PRICING_PARITY === '1';

// ── The API leg ───────────────────────────────────────────────────────────
// Loaded at runtime (not a static import) so this package's `tsc` never
// type-checks API sources; vitest.config.ts points the API's `@ocopus/domain`
// at this package's sources.
type ApiPricer = (
  menu: PricingMenu,
  lines: ReadonlyArray<SubmittedLine>,
  options?: { allowUnavailable?: boolean },
) => PricedLine[];
let apiPriceSubmittedLines: ApiPricer;

// ── Menus ─────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
type Menu = { revision: number; items: Json[]; categories: Json[]; modifierGroups?: Json[] };

/** The fields pricing, tax and kitchen routing read (images/copy dropped). */
const ITEM_FIELDS = [
  'id',
  'name',
  'price',
  'categoryId',
  'isAvailable',
  'requiresKitchen',
  'modifiers',
  'modifierGroupIds',
  'isCombo',
  'comboComponents',
  'taxCode',
  'customTaxRate',
  'mrp',
] as const;
const pickItem = (raw: Json): Json =>
  Object.fromEntries(ITEM_FIELDS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
const pickCategory = (raw: Json): Json =>
  Object.fromEntries(
    (['id', 'name', 'requiresKitchen'] as const).filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]),
  );

/** A template as `MenuService.seedTemplate` lays it out, with stable ids. */
function templateMenu(key: string): Menu {
  const t = MENU_TEMPLATES[key]!;
  const categories: Json[] = [];
  const items: Json[] = [];
  t.categories.forEach((c, ci) => {
    const categoryId = `c-${key}-${ci + 1}`;
    categories.push({ id: categoryId, name: c.name });
    c.items.forEach((it, ii) => {
      items.push(pickItem({ id: `m-${key}-${ci + 1}-${ii + 1}`, name: it.name, price: it.price, categoryId, isAvailable: true }));
    });
  });
  return { revision: 1, items, categories };
}

/**
 * The seed menu, evaluated from the seed script's own source (the
 * `const categories = [` … `// End of the demo menu` block) with deterministic
 * ids, so a seed change shows up here.
 */
function seedMenu(): Menu {
  const src = readFileSync(resolve(API_ROOT, 'prisma/seed.ts'), 'utf8').replace(/\r\n/g, '\n');
  const nowAt = src.indexOf('const now = new Date().toISOString();');
  const start = src.indexOf('const categories = [', nowAt);
  const end = src.indexOf('// End of the demo menu', start);
  if (nowAt < 0 || start < 0 || end < 0) throw new Error('seed menu block not found in prisma/seed.ts');
  let n = 0;
  const uuidv4 = () => `seed-${String(++n).padStart(4, '0')}`;
  const images = new Proxy({}, { get: () => new Proxy({}, { get: () => '' }) });
  const run = vm.runInNewContext(
    `(function (uuidv4, images, now) {\n${src.slice(start, end)}\nreturn { categories, items };\n})`,
    {},
  ) as (u: () => string, i: unknown, now: string) => { categories: Json[]; items: Json[] };
  const out = run(uuidv4, images, '2026-01-01T00:00:00.000Z');
  return { revision: 1, items: out.items.map(pickItem), categories: out.categories.map(pickCategory) };
}

/** The contract menu: every option/group/combo/availability rule in one place. */
const CONTRACT: Menu = {
  revision: 12,
  categories: [
    { id: 'c-food', name: 'Food', requiresKitchen: true },
    { id: 'c-bev', name: 'Drinks', requiresKitchen: false },
  ],
  items: [
    {
      id: 'm-pizza',
      name: 'Margherita',
      price: 300,
      categoryId: 'c-food',
      taxCode: '996331',
      modifiers: {
        sizes: [
          { id: 's-reg', name: 'Regular', price: 0 },
          { id: 's-lg', name: 'Large', price: 120 },
          { id: 's-xl', name: 'Party', price: 200, isAvailable: false },
        ],
        addOns: [
          { id: 'a-cheese', name: 'Extra cheese', price: 40 },
          { id: 'a-olive', name: 'Olives', price: 25 },
        ],
      },
      modifierGroupIds: ['g-crust', 'g-dips'],
    },
    {
      id: 'm-burger',
      name: 'Veg burger',
      price: 180,
      categoryId: 'c-food',
      modifiers: {
        spiceLevels: [
          { id: 'sp-mild', name: 'Mild', price: 0 },
          { id: 'sp-hot', name: 'Hot', price: 10 },
        ],
      },
      modifierGroupIds: ['g-side'],
    },
    { id: 'm-cola', name: 'Cola', price: 60, categoryId: 'c-bev', taxCode: '2202', customTaxRate: 18 },
    { id: 'm-fries', name: 'Fries', price: 90, categoryId: 'c-food' },
    { id: 'm-cake', name: 'Brownie', price: 33.33, categoryId: 'c-food', customTaxRate: 12 },
    { id: 'm-shake', name: 'Mango shake', price: 150, categoryId: 'c-bev', isAvailable: false },
    {
      id: 'm-combo',
      name: 'Burger meal',
      price: 299,
      categoryId: 'c-food',
      isCombo: true,
      comboComponents: [
        { menuItemId: 'm-burger', name: 'Veg burger', quantity: 1 },
        { menuItemId: 'm-fries', name: 'Fries', quantity: 1 },
        { menuItemId: 'm-cola', name: 'Cola', quantity: 1 },
      ],
    },
    {
      id: 'm-combo-86',
      name: 'Shake meal',
      price: 279,
      categoryId: 'c-food',
      isCombo: true,
      comboComponents: [
        { menuItemId: 'm-burger', name: 'Veg burger', quantity: 1 },
        { menuItemId: 'm-shake', name: 'Mango shake', quantity: 1 },
      ],
    },
  ],
  modifierGroups: [
    {
      id: 'g-crust',
      name: 'Crust',
      required: true,
      options: [
        { id: 'o-thin', name: 'Thin', price: 0 },
        { id: 'o-stuffed', name: 'Cheese burst', price: 60 },
      ],
    },
    {
      id: 'g-dips',
      name: 'Dips',
      multiSelect: true,
      maxSelections: 2,
      options: [
        { id: 'o-garlic', name: 'Garlic', price: 20 },
        { id: 'o-salsa', name: 'Salsa', price: 15 },
        { id: 'o-mayo', name: 'Mayo', price: 15 },
      ],
    },
    {
      id: 'g-side',
      name: 'Side',
      minSelections: 0,
      options: [
        { id: 'o-slaw', name: 'Slaw', price: 30, isAvailable: false },
        { id: 'o-salad', name: 'Salad', price: 45 },
      ],
    },
    { id: 'g-unattached', name: 'Not on any item', options: [{ id: 'o-gold', name: 'Gold leaf', price: 999 }] },
  ],
};

// ── Pricing kits (`GET …/sync/pricing`, `OrderService.offlinePricingKit`) ──

const KITS: Record<string, ReducerPricingKit> = {
  flat5sc10: { tax: { mode: 'flat' }, regimeDefaultRate: 5, flatRate: 5, serviceChargeRate: 10 },
  gstIntra: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 10,
  },
  gstInter: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27', placeOfSupply: '29' },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 7.5,
  },
  // TAX-2: a shop whose prices include GST (Settings › Tax), one item excepted.
  gstIntraIncl: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27', pricesIncludeTax: true },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 10,
    priceInclusion: { 'r-alter': false },
  },
  gstInterIncl: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27', placeOfSupply: '29', pricesIncludeTax: true },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 10,
  },
  // RX-21: a shop with schemes (IST windows): one not running yet.
  gstIntraSchemes: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 10,
    utcOffsetMinutes: 330,
    promotions: [
      { id: 'p-bxgy', name: 'Buy 1 get 1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1, target: { menuItemIds: ['m-tee', 'm-kurta'] } },
      { id: 'p-outer15', name: 'Outerwear 15%', kind: 'percent_off', value: 15, target: { menuItemIds: ['m-jacket', 'm-blazer'] } },
      { id: 'p-xxl', name: 'XXL ₹300 off', kind: 'amount_off', value: 300, target: { variantIds: ['jkt-xxl'] } },
      {
        id: 'p-tier',
        name: 'Spend ₹5,000',
        kind: 'bill_tier',
        tiers: [
          { minSubtotal: 5000, type: 'percentage', value: 5 },
          { minSubtotal: 10000, type: 'fixed', value: 1000 },
        ],
      },
      { id: 'p-later', name: 'New year', kind: 'percent_off', value: 50, startsOn: '2027-01-01' },
    ],
  },
  gstIntraInclSchemes: {
    tax: { mode: 'regime', regime: 'gst_india', regionCode: '27', pricesIncludeTax: true },
    regimeDefaultRate: 5,
    flatRate: 0,
    serviceChargeRate: 10,
    utcOffsetMinutes: 330,
    promotions: [{ id: 'p-two-tees', name: '2 tees for ₹1,799', kind: 'n_for_price', bundleQty: 2, bundlePrice: 1799, target: { menuItemIds: ['r-tee'] } }],
  },
};

// ── Cases ─────────────────────────────────────────────────────────────────

interface Case {
  id: string;
  menu: string;
  kit: keyof typeof KITS;
  orderType: string;
  lines: SubmittedLine[];
  discount?: { type: 'percentage' | 'fixed'; value: number };
}

type Opt = { id: string; name?: string; price: number };
const fresh = (o: Opt) => ({ id: o.id, ...(o.name && { name: o.name }), price: o.price });

/** One of every item, quantities 1–3, prices as on the menu. */
function everyItem(menu: Menu, withOptions: boolean): SubmittedLine[] {
  return menu.items.map((raw, i) => {
    const it = raw as { id: string; name: string; price: number; modifiers?: Record<string, Opt[] | undefined> };
    const line: SubmittedLine = { menuItemId: it.id, name: it.name, quantity: (i % 3) + 1, basePrice: it.price };
    if (withOptions && it.modifiers) {
      const sizes = (it.modifiers.sizes ?? []).filter((o) => (o as { isAvailable?: boolean }).isAvailable !== false);
      const spice = (it.modifiers.spiceLevels ?? []).filter((o) => (o as { isAvailable?: boolean }).isAvailable !== false);
      const addOns = (it.modifiers.addOns ?? []).filter((o) => (o as { isAvailable?: boolean }).isAvailable !== false);
      const mods: Record<string, unknown> = {};
      if (sizes.length) mods.size = fresh(sizes[sizes.length - 1]!);
      if (spice.length) mods.spiceLevel = fresh(spice[spice.length - 1]!);
      if (addOns.length) mods.addOns = addOns.slice(0, 2).map(fresh);
      if (Object.keys(mods).length) line.modifiers = mods;
    }
    return line;
  });
}

const L = (menuItemId: string, quantity: number, basePrice?: number, modifiers?: SubmittedLine['modifiers']): SubmittedLine => ({
  menuItemId,
  quantity,
  ...(basePrice !== undefined && { basePrice }),
  ...(modifiers && { modifiers }),
});
const crustThin = { id: 'o-thin', price: 0 };

const CONTRACT_CASES: Omit<Case, 'menu'>[] = [
  {
    id: 'size-and-add-ons',
    kit: 'gstIntra',
    orderType: 'dine_in',
    lines: [
      L('m-pizza', 2, 300, {
        size: { id: 's-lg', price: 120 },
        addOns: [
          { id: 'a-cheese', price: 40 },
          { id: 'a-olive', price: 25 },
          crustThin,
        ],
      }),
    ],
  },
  {
    id: 'library-groups',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [
      L('m-pizza', 1, 300, {
        size: { id: 's-reg', price: 0 },
        addOns: [
          { id: 'o-stuffed', price: 60 },
          { id: 'o-garlic', price: 20 },
          { id: 'o-salsa', price: 15 },
        ],
      }),
      L('m-burger', 3, 180, { spiceLevel: { id: 'sp-hot', price: 10 }, addOns: [{ id: 'o-salad', price: 45 }] }),
    ],
  },
  { id: 'combo', kit: 'flat5sc10', orderType: 'dine_in', lines: [L('m-combo', 2, 299)] },
  {
    id: 'mixed-gst-rates-intra',
    kit: 'gstIntra',
    orderType: 'dine_in',
    lines: [L('m-cola', 3, 60), L('m-cake', 3, 33.33), L('m-fries', 1, 90)],
  },
  {
    id: 'mixed-gst-rates-inter',
    kit: 'gstInter',
    orderType: 'dine_in',
    lines: [L('m-cola', 3, 60), L('m-cake', 3, 33.33), L('m-fries', 1, 90)],
  },
  {
    id: 'discount-and-service-charge',
    kit: 'flat5sc10',
    orderType: 'dine_in',
    discount: { type: 'percentage', value: 10 },
    lines: [L('m-cake', 7, 33.33), L('m-burger', 1, 180)],
  },
  // Refused by the API (400), priced offline (allowUnavailable / basePrice ignored).
  { id: 'unavailable-item', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-shake', 1, 150)] },
  { id: 'combo-component-unavailable', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-combo-86', 1, 279)] },
  { id: 'stale-item-price', kit: 'flat5sc10', orderType: 'dine_in', lines: [L('m-fries', 2, 80)] },
  {
    id: 'unavailable-option',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [L('m-pizza', 1, 300, { size: { id: 's-xl', price: 200 }, addOns: [crustThin] })],
  },
  { id: 'group-min-missing', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-pizza', 1, 300)] },
  {
    id: 'unavailable-group-option',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [L('m-burger', 1, 180, { addOns: [{ id: 'o-slaw', price: 30 }] })],
  },
  // Refused by every pricer: the hub falls back to the payload.
  { id: 'unknown-item', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-fries', 1, 90), L('m-ghost', 2, 50)] },
  {
    id: 'stale-option-price',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [L('m-pizza', 1, 300, { size: { id: 's-lg', price: 100 }, addOns: [crustThin] })],
  },
  {
    id: 'unknown-option',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [L('m-pizza', 1, 300, { addOns: [crustThin, { id: 'o-gold', price: 999 }] })],
  },
  {
    id: 'duplicate-option',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [
      L('m-pizza', 1, 300, {
        addOns: [crustThin, { id: 'o-garlic', price: 20 }, { id: 'o-garlic', price: 20 }],
      }),
    ],
  },
  {
    id: 'group-max-exceeded',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [
      L('m-pizza', 1, 300, {
        addOns: [crustThin, { id: 'o-garlic', price: 20 }, { id: 'o-salsa', price: 15 }, { id: 'o-mayo', price: 15 }],
      }),
    ],
  },
];

/**
 * TAX-1: an apparel/footwear shop under the India slab (5% ≤ ₹2,500 per
 * piece / pair, 18% above, from 22 Sep 2025; docs/tax/gst-rate-rules.md).
 * Items carry the rate a shop would configure (5%); the rules re-rate them
 * per unit after the discount and service charge are allocated. The capture
 * (2026-10-24) is after the slab came in.
 */
const APPAREL: Menu = {
  revision: 3,
  categories: [{ id: 'c-wear', name: 'Clothing', requiresKitchen: false }],
  items: [
    { id: 'm-tee', name: 'Cotton tee', price: 999, categoryId: 'c-wear', taxCode: '61091000', customTaxRate: 5 },
    { id: 'm-jacket', name: 'Wool jacket', price: 3200, categoryId: 'c-wear', taxCode: '6201', customTaxRate: 5 },
    { id: 'm-blazer', name: 'Linen blazer', price: 2800, categoryId: 'c-wear', taxCode: '620333', customTaxRate: 5 },
    { id: 'm-kurta', name: 'Kurta', price: 1500, categoryId: 'c-wear', taxCode: '6211', customTaxRate: 5 },
    { id: 'm-edge', name: 'Saree (at the line)', price: 2500, categoryId: 'c-wear', taxCode: '6211', customTaxRate: 5 },
    { id: 'm-over', name: 'Saree (a paisa over)', price: 2500.01, categoryId: 'c-wear', taxCode: '6211', customTaxRate: 5 },
    { id: 'm-shoe', name: 'Leather shoes (pair)', price: 2600, categoryId: 'c-wear', taxCode: '6403 99 90', customTaxRate: 5 },
    { id: 'm-insole', name: 'Insoles', price: 3000, categoryId: 'c-wear', taxCode: '6406', customTaxRate: 18 },
    { id: 'm-worn', name: 'Vintage coat (worn clothing)', price: 3000, categoryId: 'c-wear', taxCode: '6309', customTaxRate: 5 },
    { id: 'm-quilt-set', name: 'Bedsheet set', price: 2400, categoryId: 'c-wear', taxCode: '6304', customTaxRate: 5 },
    { id: 'm-coffee', name: 'Coffee (café corner)', price: 180, categoryId: 'c-wear', taxCode: '996331', customTaxRate: 5 },
    { id: 'm-nohsn', name: 'Alteration', price: 3000, categoryId: 'c-wear', customTaxRate: 18 },
  ],
};

const SLAB_CASES: Omit<Case, 'menu'>[] = [
  { id: 'slab:below-line', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-tee', 3, 999)] },
  { id: 'slab:above-line', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-jacket', 1, 3200)] },
  // ₹2,800 less 15% = ₹2,380 a piece: the discount takes it to 5%.
  {
    id: 'slab:discount-crosses-down',
    kit: 'gstIntra',
    orderType: 'takeaway',
    discount: { type: 'percentage', value: 15 },
    lines: [L('m-blazer', 1, 2800)],
  },
  // A fixed ₹250 on ₹2,800 + ₹999: allocated pro rata, the blazer keeps about ₹2,616 (18%).
  {
    id: 'slab:fixed-discount-allocated',
    kit: 'gstIntra',
    orderType: 'takeaway',
    discount: { type: 'fixed', value: 250 },
    lines: [L('m-blazer', 1, 2800), L('m-tee', 1, 999)],
  },
  // Per unit, not per line: 2 × ₹1,500 is ₹3,000 a line but ₹1,500 a piece (5%).
  { id: 'slab:per-unit-not-per-line', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-kurta', 2, 1500)] },
  { id: 'slab:exactly-2500', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-edge', 2, 2500)] },
  { id: 'slab:a-paisa-over', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-over', 1, 2500.01)] },
  // Footwear by the pair; parts of footwear (6406) keep the item's own rate.
  { id: 'slab:footwear-and-parts', kit: 'gstIntra', orderType: 'takeaway', lines: [L('m-shoe', 2, 2600), L('m-insole', 1, 3000)] },
  // Carve-outs and no-rule lines keep their configured rate.
  {
    id: 'slab:carve-outs-and-no-rule',
    kit: 'gstIntra',
    orderType: 'takeaway',
    lines: [L('m-worn', 1, 3000), L('m-coffee', 2, 180), L('m-nohsn', 1, 3000), L('m-quilt-set', 1, 2400)],
  },
  // Dine-in service charge (10%) is part of the taxable value: ₹2,400 → ₹2,640 a set (18%).
  { id: 'slab:service-charge-crosses-up', kit: 'gstIntra', orderType: 'dine_in', lines: [L('m-quilt-set', 1, 2400)] },
  {
    id: 'slab:inter-state-igst',
    kit: 'gstInter',
    orderType: 'takeaway',
    discount: { type: 'percentage', value: 10 },
    lines: [L('m-jacket', 1, 3200), L('m-blazer', 1, 2800), L('m-tee', 2, 999)],
  },
  // A flat-rate business has no rate rules.
  { id: 'slab:flat-kit-no-rules', kit: 'flat5sc10', orderType: 'takeaway', lines: [L('m-jacket', 1, 3200)] },
];

/**
 * TAX-2: a retail shop pricing at the MRP on the tag (GST inside). The slab
 * is tested on the value back-calculated from the inclusive price (5% up to
 * ₹2,625 inclusive a piece, 18% above ₹2,950, 18% in between: the fixed
 * point, docs/tax/gst-rate-rules.md §5). The MRP cap is checked by the
 * server's order composition with the tax setting (`assertLineWithinMrp`),
 * not by these pricers; see pricing-tax-inclusive.test.ts.
 */
const RETAIL: Menu = {
  revision: 4,
  categories: [{ id: 'c-shop', name: 'Shop', requiresKitchen: false }],
  items: [
    { id: 'r-tee', name: 'Cotton tee', price: 999, mrp: 999, categoryId: 'c-shop', taxCode: '61091000', customTaxRate: 5 },
    { id: 'r-blazer', name: 'Linen blazer', price: 3000, mrp: 3299, categoryId: 'c-shop', taxCode: '620333', customTaxRate: 5 },
    { id: 'r-kurta', name: 'Kurta (at the line)', price: 2625, mrp: 2625, categoryId: 'c-shop', taxCode: '6211', customTaxRate: 5 },
    { id: 'r-gap', name: 'Saree (between the lines)', price: 2800, mrp: 2800, categoryId: 'c-shop', taxCode: '6211', customTaxRate: 5 },
    { id: 'r-odd', name: 'Scarf (rounding residual)', price: 1049.37, categoryId: 'c-shop', taxCode: '6117', customTaxRate: 5 },
    { id: 'r-cola', name: 'Cola (no rule)', price: 40, mrp: 40, categoryId: 'c-shop', taxCode: '2202', customTaxRate: 18 },
    { id: 'r-alter', name: 'Alteration (priced ex-tax)', price: 200, categoryId: 'c-shop', taxCode: '998821', customTaxRate: 18 },
  ],
};

const INCLUSIVE_CASES: Omit<Case, 'menu'>[] = [
  { id: 'incl:no-rule', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-cola', 3, 40)] },
  { id: 'incl:slab-below', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-tee', 2, 999)] },
  { id: 'incl:slab-above', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-blazer', 1, 3000)] },
  // ₹3,000 less 15% = ₹2,550 inclusive = ₹2,428.57 taxable at 5%: the discount takes it to 5%.
  {
    id: 'incl:discount-crosses-down',
    kit: 'gstIntraIncl',
    orderType: 'takeaway',
    discount: { type: 'percentage', value: 15 },
    lines: [L('r-blazer', 1, 3000)],
  },
  // A fixed ₹300 off ₹3,000 + ₹999, pro rata: the blazer keeps about ₹2,775 (between the lines: 18%).
  {
    id: 'incl:fixed-discount-allocated',
    kit: 'gstIntraIncl',
    orderType: 'takeaway',
    discount: { type: 'fixed', value: 300 },
    lines: [L('r-blazer', 1, 3000), L('r-tee', 1, 999)],
  },
  { id: 'incl:qty-at-the-line', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-kurta', 3, 2625)] },
  { id: 'incl:between-the-lines', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-gap', 1, 2800)] },
  { id: 'incl:per-head-residual', kit: 'gstIntraIncl', orderType: 'takeaway', lines: [L('r-odd', 1, 1049.37)] },
  // The excepted item adds its GST on top; the rest cost their price.
  {
    id: 'incl:mixed-with-exception',
    kit: 'gstIntraIncl',
    orderType: 'takeaway',
    lines: [L('r-tee', 1, 999), L('r-alter', 1, 200)],
  },
  { id: 'incl:service-charge', kit: 'gstIntraIncl', orderType: 'dine_in', lines: [L('r-cola', 2, 40), L('r-tee', 1, 999)] },
  {
    id: 'incl:inter-state-igst',
    kit: 'gstInterIncl',
    orderType: 'takeaway',
    discount: { type: 'percentage', value: 10 },
    lines: [L('r-blazer', 1, 3000), L('r-tee', 2, 999), L('r-odd', 1, 1049.37)],
  },
  // The same menu on a tax-exclusive business: tax on top, as before TAX-2.
  { id: 'incl:exclusive-business', kit: 'gstIntra', orderType: 'takeaway', lines: [L('r-tee', 2, 999), L('r-blazer', 1, 3000)] },
];

/**
 * CAT-9: a clothing shop selling by variant (size × colour). Variant prices
 * are absolute (absent = the item's); the TAX-1 slab and the TAX-2 inclusive
 * back-calculation apply per variant, on its own price: the ₹2,400 and
 * ₹2,800 jackets of one style land in different slabs.
 */
const VARIANTS: Menu = {
  revision: 5,
  categories: [{ id: 'c-wear', name: 'Clothing', requiresKitchen: false }],
  items: [
    {
      id: 'v-tee',
      name: 'Cotton tee',
      price: 999,
      categoryId: 'c-wear',
      taxCode: '61091000',
      customTaxRate: 5,
      variantAxes: [
        { key: 'size', label: 'Size' },
        { key: 'colour', label: 'Colour' },
      ],
      variants: [
        { id: 'tee-m-navy', values: { size: 'M', colour: 'Navy' }, sku: 'TEE-NV-M', sortOrder: 0 },
        { id: 'tee-xl-navy', values: { size: 'XL', colour: 'Navy' }, price: 1099, sortOrder: 1 },
        { id: 'tee-s-red', values: { size: 'S', colour: 'Red' }, isAvailable: false, sortOrder: 2 },
      ],
    },
    {
      id: 'v-jacket',
      name: 'Wool jacket',
      price: 2400,
      mrp: 2999,
      categoryId: 'c-wear',
      taxCode: '6201',
      customTaxRate: 5,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'jkt-m', values: { size: 'M' }, sortOrder: 0 },
        { id: 'jkt-xxl', values: { size: 'XXL' }, price: 2800, mrp: 2999, sortOrder: 1 },
      ],
    },
    { id: 'v-socks', name: 'Socks', price: 199, categoryId: 'c-wear', taxCode: '6115', customTaxRate: 5 },
  ],
};

const V = (menuItemId: string, variantId: string | undefined, quantity: number, basePrice?: number): SubmittedLine => ({
  menuItemId,
  quantity,
  ...(variantId !== undefined && { variantId }),
  ...(basePrice !== undefined && { basePrice }),
});

const VARIANT_CASES: Omit<Case, 'menu'>[] = [
  // The inherited price, an own price and a plain item side by side.
  {
    id: 'variant:inherited-and-own-price',
    kit: 'gstIntra',
    orderType: 'counter',
    lines: [V('v-tee', 'tee-m-navy', 2, 999), V('v-tee', 'tee-xl-navy', 1, 1099), V('v-socks', undefined, 3, 199)],
  },
  // One style, two slabs: ₹2,400 a piece at 5%, ₹2,800 at 18% (per unit).
  {
    id: 'variant:slab-per-variant',
    kit: 'gstIntra',
    orderType: 'counter',
    lines: [V('v-jacket', 'jkt-m', 1, 2400), V('v-jacket', 'jkt-xxl', 1, 2800)],
  },
  // TAX-2 inclusive: the back-calculated value decides the slab per variant.
  {
    id: 'variant:inclusive-per-variant',
    kit: 'gstIntraIncl',
    orderType: 'counter',
    discount: { type: 'percentage', value: 10 },
    lines: [V('v-jacket', 'jkt-m', 1, 2400), V('v-jacket', 'jkt-xxl', 2, 2800), V('v-tee', 'tee-xl-navy', 1, 1099)],
  },
  // R10: an old till's variant-less line is refused online; offline the
  // reducer can't price it either (the hub falls back to the payload).
  { id: 'variant:required', kit: 'gstIntra', orderType: 'counter', lines: [V('v-tee', undefined, 1, 999)] },
  { id: 'variant:unknown', kit: 'gstIntra', orderType: 'counter', lines: [V('v-tee', 'tee-nope', 1, 999)] },
  // Switched off: refused online, sold offline (the kitchen may have it).
  { id: 'variant:unavailable', kit: 'gstIntra', orderType: 'counter', lines: [V('v-tee', 'tee-s-red', 1, 999)] },
  // Stale: the till still had the item price for the XL.
  { id: 'variant:stale-price', kit: 'gstIntra', orderType: 'counter', lines: [V('v-tee', 'tee-xl-navy', 1, 999)] },
];

/**
 * RX-20: line discounts. Each comes off its line before the order discount
 * and the tax, so the TAX-1 slab is tested on the per-unit value after it
 * (and the TAX-2 inclusive back-calculation runs on the net amount). A line
 * may also name who sold it (`soldBy`): carried, never priced. The domain
 * clamps an out-of-range discount (the API refuses it before pricing, 400
 * `LINE_DISCOUNT_INVALID`; a device never refuses a sale already taken).
 */
const LD = (line: SubmittedLine, discount: { type: 'percentage' | 'fixed'; value: number }, soldBy?: string): SubmittedLine => ({
  ...line,
  discount,
  ...(soldBy && { soldBy }),
});

const LINE_DISCOUNT_APPAREL: Omit<Case, 'menu'>[] = [
  // ₹2,800 less 15% on the line = ₹2,380 a piece: 5%, not 18%.
  {
    id: 'line-discount:slab-crosses-down',
    kit: 'gstIntra',
    orderType: 'counter',
    lines: [LD(L('m-blazer', 1, 2800), { type: 'percentage', value: 15 })],
  },
  // Line first (₹200 off the blazer), then 10% of the net subtotal, allocated
  // pro rata to the net lines; the second line names its own salesperson.
  {
    id: 'line-discount:then-order-discount',
    kit: 'gstIntra',
    orderType: 'counter',
    discount: { type: 'percentage', value: 10 },
    lines: [LD(L('m-blazer', 1, 2800), { type: 'fixed', value: 200 }), LD(L('m-tee', 2, 999), { type: 'percentage', value: 5 }, 'u-sales-2')],
  },
  // A fixed amount above the line is clamped to the line by the pricers.
  { id: 'line-discount:clamped-to-line', kit: 'gstIntra', orderType: 'counter', lines: [LD(L('m-tee', 1, 999), { type: 'fixed', value: 5000 })] },
  { id: 'line-discount:inter-state-igst', kit: 'gstInter', orderType: 'counter', lines: [LD(L('m-jacket', 1, 3200), { type: 'percentage', value: 25 }), L('m-tee', 1, 999)] },
];

const LINE_DISCOUNT_RETAIL: Omit<Case, 'menu'>[] = [
  // ₹3,000 inclusive less 15% = ₹2,550 inclusive: back-calculated, 5%.
  { id: 'line-discount:incl-crosses-down', kit: 'gstIntraIncl', orderType: 'counter', lines: [LD(L('r-blazer', 1, 3000), { type: 'percentage', value: 15 })] },
  {
    id: 'line-discount:incl-with-order-fixed',
    kit: 'gstIntraIncl',
    orderType: 'counter',
    discount: { type: 'fixed', value: 300 },
    lines: [LD(L('r-blazer', 1, 3000), { type: 'fixed', value: 100 }), LD(L('r-tee', 2, 999), { type: 'percentage', value: 10 }), L('r-odd', 1, 1049.37)],
  },
];

const LINE_DISCOUNT_VARIANTS: Omit<Case, 'menu'>[] = [
  // Per unit after the line discount: 2 × ₹2,800 less 10% = ₹2,520 a piece (18%); less 15% = ₹2,380 (5%).
  {
    id: 'line-discount:variant-per-unit',
    kit: 'gstIntra',
    orderType: 'counter',
    lines: [LD(V('v-jacket', 'jkt-xxl', 2, 2800), { type: 'percentage', value: 10 }), LD(V('v-jacket', 'jkt-xxl', 2, 2800), { type: 'percentage', value: 15 })],
  },
];

const LINE_DISCOUNT_CONTRACT: Omit<Case, 'menu'>[] = [
  // 100% off one line; the service charge is on the net subtotal.
  {
    id: 'line-discount:hundred-percent-and-service-charge',
    kit: 'flat5sc10',
    orderType: 'dine_in',
    lines: [LD(L('m-cake', 3, 33.33), { type: 'percentage', value: 100 }), L('m-burger', 1, 180)],
  },
];

/**
 * RX-21: schemes. Price rules come off before the line discount, the order
 * discount and the tax, so the TAX-1 slab is tested per unit after them and
 * a TAX-2 inclusive line is back-calculated from what is left. A set's
 * saving (BxGy, N for ₹X) is shared by every unit of the set pro rata.
 */
const SCHEME_APPAREL: Omit<Case, 'menu'>[] = [
  // Two tees B1G1 (999 free, shared), the blazer 15% off (₹2,380: 5%), the jacket 15% off (₹2,720: still 18%).
  {
    id: 'scheme:bxgy-and-slab',
    kit: 'gstIntraSchemes',
    orderType: 'counter',
    lines: [L('m-tee', 2, 999), L('m-blazer', 1, 2800), L('m-jacket', 1, 3200)],
  },
  // One set across two lines: the kurta paid, the tee (the cheaper) free; both carry a share.
  { id: 'scheme:bxgy-across-lines', kit: 'gstIntraSchemes', orderType: 'counter', lines: [L('m-tee', 1, 999), L('m-kurta', 1, 1500)] },
  // ₹5,200 of lines without an item scheme: 5% off as a bill tier.
  { id: 'scheme:bill-tier', kit: 'gstIntraSchemes', orderType: 'counter', lines: [L('m-shoe', 2, 2600), L('m-tee', 1, 999)] },
  // Scheme, then the line discount on what is left, then the order discount.
  {
    id: 'scheme:then-line-and-order-discount',
    kit: 'gstIntraSchemes',
    orderType: 'counter',
    discount: { type: 'fixed', value: 100 },
    lines: [LD(L('m-blazer', 1, 2800), { type: 'percentage', value: 10 }), LD(L('m-kurta', 2, 1500), { type: 'fixed', value: 50 })],
  },
];

const SCHEME_RETAIL: Omit<Case, 'menu'>[] = [
  // Inclusive (MRP) tees, 2 for ₹1,799: the third at full price.
  { id: 'scheme:incl-n-for-price', kit: 'gstIntraInclSchemes', orderType: 'counter', lines: [L('r-tee', 3, 999), L('r-odd', 1, 1049.37)] },
];

const SCHEME_VARIANTS: Omit<Case, 'menu'>[] = [
  // ₹300 off the XXL variant only: ₹2,500 a piece, exactly at the slab line (5%).
  { id: 'scheme:variant-amount-off', kit: 'gstIntraSchemes', orderType: 'counter', lines: [V('v-jacket', 'jkt-xxl', 2, 2800), V('v-jacket', 'jkt-m', 1, 2400)] },
];

/**
 * RX-22: the till's "add N more to get …" hints. Hints aren't money (the
 * price is the scheme's once the line is added), but the online till reads
 * them from the server's quote and the offline till works them out over its
 * own order, so both must say the same; frozen for these cases only (the
 * existing cases' goldens stay byte-identical).
 */
const SCHEME_HINTS: Omit<Case, 'menu'>[] = [
  // One tee under buy 1 get 1: add one more, free.
  { id: 'scheme:hint-bxgy-one-short', kit: 'gstIntraSchemes', orderType: 'counter', lines: [L('m-tee', 1, 999)] },
  // ₹2,600 of plain lines: ₹2,400 more to the 5 % tier.
  { id: 'scheme:hint-tier', kit: 'gstIntraSchemes', orderType: 'counter', lines: [L('m-shoe', 1, 2600)] },
];
const HINT_CASES = new Set(SCHEME_HINTS.map((c) => c.id));

function buildCorpus(): { menus: Record<string, Menu>; cases: Case[] } {
  const menus: Record<string, Menu> = {
    contract: CONTRACT,
    seed: seedMenu(),
    apparel: APPAREL,
    retail: RETAIL,
    variants: VARIANTS,
  };
  const cases: Case[] = [];
  const templateCases = (key: string) => {
    const m = templateMenu(key);
    menus[`template:${key}`] = m;
    cases.push(
      { id: `template:${key}:dine-in-flat`, menu: `template:${key}`, kit: 'flat5sc10', orderType: 'dine_in', lines: everyItem(m, false) },
      { id: `template:${key}:takeaway-gst`, menu: `template:${key}`, kit: 'gstIntra', orderType: 'takeaway', lines: everyItem(m, false) },
    );
  };
  // QA ONB-2: the retail templates come last, so every earlier case keeps
  // its number (its order ids) and its golden byte for byte.
  for (const key of Object.keys(MENU_TEMPLATES)) {
    if (!RETAIL_TEMPLATE_KEYS.includes(key)) templateCases(key);
  }
  const seed = menus.seed!;
  const seedLines = everyItem(seed, true);
  cases.push(
    { id: 'seed:dine-in-gst-with-options', menu: 'seed', kit: 'gstIntra', orderType: 'dine_in', lines: seedLines },
    { id: 'seed:takeaway-flat-with-options', menu: 'seed', kit: 'flat5sc10', orderType: 'takeaway', lines: seedLines },
    {
      id: 'seed:stale-price',
      menu: 'seed',
      kit: 'gstIntra',
      orderType: 'dine_in',
      lines: seedLines.map((l, i) => (i === 1 ? { ...l, basePrice: Number(l.basePrice) - 1 } : l)),
    },
  );
  for (const c of CONTRACT_CASES) cases.push({ ...c, menu: 'contract' });
  for (const c of SLAB_CASES) cases.push({ ...c, menu: 'apparel' });
  for (const c of INCLUSIVE_CASES) cases.push({ ...c, menu: 'retail' });
  for (const c of VARIANT_CASES) cases.push({ ...c, menu: 'variants' });
  for (const c of LINE_DISCOUNT_APPAREL) cases.push({ ...c, menu: 'apparel' });
  for (const c of LINE_DISCOUNT_RETAIL) cases.push({ ...c, menu: 'retail' });
  for (const c of LINE_DISCOUNT_VARIANTS) cases.push({ ...c, menu: 'variants' });
  for (const c of LINE_DISCOUNT_CONTRACT) cases.push({ ...c, menu: 'contract' });
  for (const c of SCHEME_APPAREL) cases.push({ ...c, menu: 'apparel' });
  for (const c of SCHEME_RETAIL) cases.push({ ...c, menu: 'retail' });
  for (const c of SCHEME_VARIANTS) cases.push({ ...c, menu: 'variants' });
  for (const c of SCHEME_HINTS) cases.push({ ...c, menu: 'apparel' });
  for (const key of RETAIL_TEMPLATE_KEYS) templateCases(key);
  return { menus, cases };
}

// ── Running a case through each pricer ──────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100;
const uid = (prefix: string, n: number) => `0192f3a1-7c00-7abc-8def-${prefix}${String(n).padStart(10, '0')}`;

function commandFor(c: Case, n: number, revision: number): OfflineCommand {
  const capturedUnitPrices = c.lines.map((l) =>
    round2(
      Number(l.basePrice ?? 0) +
        [l.modifiers?.size, l.modifiers?.spiceLevel, ...(l.modifiers?.addOns ?? [])].reduce(
          (s, o) => s + Number(o?.price ?? 0),
          0,
        ),
    ),
  );
  return {
    v: 1,
    id: uid('c1', n),
    businessId: 'biz-parity',
    deviceId: 'till-a',
    seq: n,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: '2026-10-24T09:00:00.000Z',
    clock: { skewMs: 0, highWater: '2026-10-24T09:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: revision,
    kind: 'order.create',
    dependsOn: [],
    payload: {
      orderType: c.orderType,
      items: c.lines,
      ...(c.discount && { discount: c.discount }),
      offline: {
        orderId: uid('a1', n),
        lineIds: c.lines.map((_, i) => uid('d1', n * 100 + i)),
        capturedUnitPrices,
      },
    },
    sig: 'x',
  };
}

type ErrorOut = { code: string; reason: string; lineIndex?: number; menuItemId?: string; optionId?: string; groupId?: string };

function compactLines(lines: PricedLine[]) {
  return lines.map((p) => ({
    menuItemId: p.menuItem.id,
    name: p.name,
    quantity: p.quantity,
    basePrice: p.basePrice,
    modifierUnitPrice: p.modifierUnitPrice,
    totalPrice: p.totalPrice,
    ...(p.modifiers && { modifiers: p.modifiers }),
    ...(p.variant && { variant: p.variant }),
    ...(p.lineDiscount && { lineDiscount: p.lineDiscount }),
    ...(p.soldBy && { soldBy: p.soldBy }),
  }));
}

function viaApi(menu: Menu, lines: SubmittedLine[]): { lines: ReturnType<typeof compactLines> } | { error: ErrorOut & { status: number } } {
  try {
    return { lines: compactLines(apiPriceSubmittedLines(menu as unknown as PricingMenu, lines)) };
  } catch (e) {
    const http = e as { getStatus?: () => number; getResponse?: () => { code: string; details: Omit<ErrorOut, 'code'> } };
    if (!http.getResponse || !http.getStatus) throw e;
    const r = http.getResponse();
    return { error: { status: http.getStatus(), code: r.code, ...r.details } };
  }
}

function viaDomain(menu: Menu, lines: SubmittedLine[]): { lines: ReturnType<typeof compactLines> } | { error: ErrorOut } {
  try {
    return { lines: compactLines(priceSubmittedLines(menu as unknown as PricingMenu, lines)) };
  } catch (e) {
    if (!isOrderItemInvalidError(e)) throw e;
    return { error: { code: e.code, ...e.details } };
  }
}

/**
 * What `OrderService.createOrder` prices a till order at (no customer, no
 * promos but a manual discount). TAX-1: `stamped` = the server, whose context
 * carries the rule-set stamp (`withTaxRules` at the capture); the plain one
 * passes the capture as `supplyAt`, as the device does, so it compares 1:1
 * with the reducer. Both must charge the same.
 */
function serverOrderPricing(lines: PricedLine[], c: Case, ctx: ReducerContext, lineIds: string[], capturedAt: string, stamped = false) {
  const items = lines.map((p, i) => {
    const tax = lineTaxInfo(ctx.tax, p.menuItem as { id: string; taxCode?: string; customTaxRate?: number }, ctx.taxDefaults);
    return {
      id: lineIds[i]!,
      name: p.name,
      menuItemId: p.menuItem.id,
      ...(p.menuItem.categoryId && { categoryId: p.menuItem.categoryId }),
      ...(p.variant && { variantId: p.variant.id }),
      quantity: p.quantity,
      totalPrice: p.totalPrice,
      taxRate: tax.taxRate,
      ...(tax.taxCode && { taxCode: tax.taxCode }),
      ...(tax.taxInclusive !== undefined && { taxInclusive: tax.taxInclusive }),
      ...(p.lineDiscount && { lineDiscount: p.lineDiscount }),
    };
  });
  // RX-21: the schemes running at the sale, as `createOrder` loads them.
  const running = activePromotions(ctx.promotions, capturedAt, ctx.promotionUtcOffsetMinutes ?? 0);
  return priceOrder({
    lines: toPricingLines(items),
    ...(running.length && { promotions: running }),
    ...(c.discount && { discount: c.discount }),
    ...(ctx.serviceChargeRate != null && { serviceChargeRate: ctx.serviceChargeRate }),
    orderType: c.orderType,
    ...(stamped ? { tax: withTaxRules(ctx.tax, capturedAt) } : { supplyAt: capturedAt, tax: ctx.tax }),
  });
}

/** RX-22: the hints the server's quote would send for this cart (same lines and running rules as above). */
function serverHints(lines: PricedLine[], ctx: ReducerContext, lineIds: string[], capturedAt: string) {
  const items = lines.map((p, i) => ({
    id: lineIds[i]!,
    name: p.name,
    menuItemId: p.menuItem.id,
    ...(p.menuItem.categoryId && { categoryId: p.menuItem.categoryId }),
    ...(p.variant && { variantId: p.variant.id }),
    quantity: p.quantity,
    totalPrice: p.totalPrice,
    taxRate: 0,
    ...(p.lineDiscount && { lineDiscount: p.lineDiscount }),
  }));
  return orderPromotionHints(items, activePromotions(ctx.promotions, capturedAt, ctx.promotionUtcOffsetMinutes ?? 0));
}

/** RX-22: the hints a till works out over an order it holds (its items and the rules it was rung up with). */
const orderHints = (o: { items: unknown; pricing?: unknown } | null | undefined) =>
  o ? orderPromotionHints(o.items as Parameters<typeof orderPromotionHints>[0], pricingPromotionRules(o.pricing as never)) : [];

/** A pricing without its echoed context (the stamp is the only difference allowed). */
const moneyOf = (p: Record<string, unknown> | null | undefined) => {
  if (!p) return p;
  const { taxContext: _ctx, ...rest } = p;
  return rest;
};

/** The order fields the golden keeps (ids/timestamps are fixed inputs, not outputs). */
function orderGolden(o: Record<string, unknown>) {
  const items = (o.items as Json[]).map((i) => ({
    menuItemId: i.menuItemId,
    name: i.name,
    quantity: i.quantity,
    basePrice: i.basePrice,
    ...(i.modifierUnitPrice !== undefined && { modifierUnitPrice: i.modifierUnitPrice }),
    totalPrice: i.totalPrice,
    ...(i.modifiers !== undefined && { modifiers: i.modifiers }),
    status: i.status,
    ...(i.taxRate !== undefined && { taxRate: i.taxRate }),
    ...(i.taxCode !== undefined && { taxCode: i.taxCode }),
    ...(i.taxInclusive !== undefined && { taxInclusive: i.taxInclusive }),
    ...(i.variantId !== undefined && { variantId: i.variantId }),
    ...(i.lineDiscount !== undefined && { lineDiscount: i.lineDiscount }),
    ...(i.soldBy !== undefined && { soldBy: i.soldBy }),
    ...(i.promotionId !== undefined && { promotionId: i.promotionId }),
    ...(i.promotions !== undefined && { promotions: i.promotions }),
  }));
  return { status: o.status, items, pricing: o.pricing, balanceDue: o.balanceDue, paymentStatus: o.paymentStatus };
}

let bundle: ReturnType<typeof createHubRuntime>;
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function runCase(c: Case, n: number, menus: Record<string, Menu>) {
  const menu = menus[c.menu]!;
  const kit = KITS[c.kit]!;
  const api = viaApi(menu, c.lines);
  const domain = viaDomain(menu, c.lines);
  const ctx = reducerContextFrom(menu, kit)!;
  const cmd = commandFor(c, n, menu.revision);
  const orderId = uid('a1', n);
  const reduced = applyCommand({}, cmd, ctx)[orderId] as LocalOrder | undefined;

  // The hub: the module over the STAFF projection, and the committed bundle.
  const hubCtx = reducerContextFrom(hubMenuProjection(menu), kit);
  const hubModule = json(hubApply({}, cmd, hubCtx).orders[orderId]);
  bundle.setContext(JSON.stringify(menu), JSON.stringify(kit));
  const hubBundle = (JSON.parse(bundle.apply('{}', JSON.stringify(cmd))) as { orders: Record<string, unknown> }).orders[orderId];

  return {
    api,
    domain,
    serverPricing: 'lines' in api ? json(serverOrderPricing(apiPriceSubmittedLines(menu as unknown as PricingMenu, c.lines), c, ctx, (cmd.payload.offline as { lineIds: string[] }).lineIds, cmd.capturedAt)) : null,
    serverStamped: 'lines' in api ? json(serverOrderPricing(apiPriceSubmittedLines(menu as unknown as PricingMenu, c.lines), c, ctx, (cmd.payload.offline as { lineIds: string[] }).lineIds, cmd.capturedAt, true)) : null,
    reduced: reduced ? json(reduced) : null,
    hubModule,
    hubBundle,
    hints:
      'lines' in api
        ? {
            server: json(serverHints(apiPriceSubmittedLines(menu as unknown as PricingMenu, c.lines), ctx, (cmd.payload.offline as { lineIds: string[] }).lineIds, cmd.capturedAt)),
            reducer: json(orderHints(reduced)),
            hub: json(orderHints(hubModule as { items: unknown; pricing?: unknown } | undefined)),
            bundle: json(orderHints(hubBundle as { items: unknown; pricing?: unknown } | undefined)),
          }
        : null,
  };
}

// ── The fixture key ─────────────────────────────────────────────────────

function readFixture(): Record<string, unknown> {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
}

describe('pricing parity (FND-0a): API = domain = offline reducer = hub bundle', () => {
  const { menus, cases } = buildCorpus();
  const results = new Map<string, ReturnType<typeof runCase>>();

  beforeAll(async () => {
    const href = pathToFileURL(resolve(API_ROOT, 'src/modules/order/order-line-pricing.ts')).href;
    const mod = (await import(/* @vite-ignore */ href)) as { priceSubmittedLines: ApiPricer };
    apiPriceSubmittedLines = mod.priceSubmittedLines;
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(OUT as string, 'utf8'), sandbox);
    bundle = sandbox.LunaHub as ReturnType<typeof createHubRuntime>;
    cases.forEach((c, i) => results.set(c.id, runCase(c, i + 1, menus)));
  });

  it('covers every template, the seed menu and the contract cases', () => {
    const templates = Object.keys(MENU_TEMPLATES);
    expect(templates.length).toBeGreaterThanOrEqual(8);
    for (const t of templates) expect(cases.some((c) => c.menu === `template:${t}`)).toBe(true);
    const seed = menus.seed!;
    expect(seed.items.length).toBeGreaterThan(20);
    // The seed carries sizes and add-ons, so the options path is exercised.
    expect(seed.items.some((i) => (i.modifiers as Json | undefined)?.sizes)).toBe(true);
    expect(seed.items.some((i) => (i.modifiers as Json | undefined)?.addOns)).toBe(true);
  });

  for (const c of buildCorpus().cases) {
    it(`${c.id}: API wrapper = domain; reducer, hub module and hub bundle agree`, () => {
      const r = results.get(c.id)!;
      // (a) = (b): same lines, or the same 400 ORDER_ITEM_INVALID.
      if ('error' in r.api) {
        const { status, ...rest } = r.api.error;
        expect(status).toBe(400);
        expect(r.domain).toEqual({ error: rest });
      } else {
        expect(r.domain).toEqual(r.api);
      }
      // (d) the committed bundle answers exactly like the module.
      expect(r.hubBundle).toEqual(r.hubModule);
      if (r.reduced) {
        // The hub prices from the same reducer: same DTO.
        expect(r.hubModule).toEqual(json(hubOrderDto(r.reduced as LocalOrder)));
      }
      if ('lines' in r.api) {
        // (c) where the API accepts the cart, the reducer charges the same
        // lines and the same order price as the server's till composition.
        expect(r.reduced).not.toBeNull();
        expect(r.reduced!.items.map((i) => i.totalPrice)).toEqual(r.api.lines.map((l) => l.totalPrice));
        expect(r.reduced!.pricing).toEqual(r.serverPricing);
        // TAX-1: the server's stamped context charges exactly what the
        // device's capture-time rules do.
        expect(moneyOf(r.serverStamped as unknown as Record<string, unknown>)).toEqual(
          moneyOf(r.reduced!.pricing as unknown as Record<string, unknown>),
        );
      }
    });
  }

  // TAX-1: the slab cases charge what Notification 9/2025-CT(Rate) says, on
  // the server, the reducer and the hub alike (rates per line, rule ids).
  const SLAB_EXPECT: Record<string, Array<[number, string | undefined]>> = {
    'slab:below-line': [[5, 'in-apparel-61-lte']],
    'slab:above-line': [[18, 'in-apparel-62-gt']],
    'slab:discount-crosses-down': [[5, 'in-apparel-62-lte']],
    'slab:fixed-discount-allocated': [
      [18, 'in-apparel-62-gt'],
      [5, 'in-apparel-61-lte'],
    ],
    'slab:per-unit-not-per-line': [[5, 'in-apparel-62-lte']],
    'slab:exactly-2500': [[5, 'in-apparel-62-lte']],
    'slab:a-paisa-over': [[18, 'in-apparel-62-gt']],
    'slab:footwear-and-parts': [
      [18, 'in-footwear-6403-gt'],
      [18, undefined],
    ],
    'slab:carve-outs-and-no-rule': [
      [5, undefined],
      [5, undefined],
      [18, undefined],
      [5, 'in-madeups-63-lte'],
    ],
    'slab:service-charge-crosses-up': [[18, 'in-madeups-63-gt']],
    'slab:inter-state-igst': [
      [18, 'in-apparel-62-gt'],
      [18, 'in-apparel-62-gt'],
      [5, 'in-apparel-61-lte'],
    ],
  };
  for (const [id, expected] of Object.entries(SLAB_EXPECT)) {
    it(`${id}: rated per unit after discount allocation`, () => {
      const r = results.get(id)!;
      for (const pricing of [r.reduced!.pricing, r.serverPricing, r.serverStamped] as Array<{
        taxBreakdown?: { items: Array<{ taxRate: number; taxRule?: string }> };
        taxRules?: { set: string; version: number; supplyDate: string };
      }>) {
        expect(pricing.taxBreakdown!.items.map((i) => [i.taxRate, i.taxRule])).toEqual(expected);
        if (expected.some(([, rule]) => rule)) {
          expect(pricing.taxRules).toEqual({ set: 'in-gst', version: 1, supplyDate: '2026-10-24' });
        } else {
          expect(pricing.taxRules).toBeUndefined();
        }
      }
    });
  }

  // TAX-2: inclusive cases charge exactly the inclusive amount (after the
  // discount; plus GST on tax-exclusive lines and the service charge's own
  // share), with the slab tested on the back-calculated per-unit value.
  const INCL_EXPECT: Record<string, { total: number; rates: Array<[number, string | undefined]> }> = {
    'incl:no-rule': { total: 120, rates: [[18, undefined]] },
    'incl:slab-below': { total: 1998, rates: [[5, 'in-apparel-61-lte']] },
    'incl:slab-above': { total: 3000, rates: [[18, 'in-apparel-62-gt']] },
    'incl:discount-crosses-down': { total: 2550, rates: [[5, 'in-apparel-62-lte']] },
    'incl:fixed-discount-allocated': {
      total: 3699,
      rates: [
        [18, 'in-apparel-62-gt'],
        [5, 'in-apparel-61-lte'],
      ],
    },
    'incl:qty-at-the-line': { total: 7875, rates: [[5, 'in-apparel-62-lte']] },
    'incl:between-the-lines': { total: 2800, rates: [[18, 'in-apparel-62-gt']] },
    'incl:per-head-residual': { total: 1049.37, rates: [[5, 'in-apparel-61-lte']] },
    'incl:mixed-with-exception': {
      total: 1235,
      rates: [
        [5, 'in-apparel-61-lte'],
        [18, undefined],
      ],
    },
    'incl:service-charge': {
      total: 1186.9,
      rates: [
        [18, undefined],
        [5, 'in-apparel-61-lte'],
      ],
    },
  };
  for (const [id, expected] of Object.entries(INCL_EXPECT)) {
    it(`${id}: the customer pays the inclusive price; slab on the back-calculated value`, () => {
      const r = results.get(id)!;
      for (const pricing of [r.reduced!.pricing, r.serverPricing, r.serverStamped] as Array<{
        total: number;
        taxInclusive?: true;
        taxBreakdown?: { items: Array<{ taxRate: number; taxRule?: string }> };
      }>) {
        expect(pricing.total).toBe(expected.total);
        expect(pricing.taxInclusive).toBe(true);
        expect(pricing.taxBreakdown!.items.map((i) => [i.taxRate, i.taxRule])).toEqual(expected.rates);
      }
    });
  }

  it('incl:per-head-residual: CGST and SGST rounded one by one; the taxable value absorbs the paisa', () => {
    const item = results.get('incl:per-head-residual')!.reduced!.pricing.taxBreakdown!.items[0]!;
    expect(item.components.map((c) => c.amount)).toEqual([24.99, 24.99]);
    expect(item.taxableValue).toBe(999.39);
  });

  it('incl:exclusive-business: the same items add GST on top on a tax-exclusive business', () => {
    const p = results.get('incl:exclusive-business')!.reduced!.pricing;
    expect(p.taxInclusive).toBeUndefined();
    expect(p.total).toBe(Math.round((p.subtotal + p.taxAmount) * 100) / 100);
  });

  it('slab:flat-kit-no-rules: a flat-rate business keeps its one rate', () => {
    const p = results.get('slab:flat-kit-no-rules')!.reduced!.pricing;
    expect(p.taxBreakdown).toBeUndefined();
    expect(p.taxRules).toBeUndefined();
    expect(p.taxAmount).toBe(160);
  });

  // RX-22: the quote's hints = the offline till's = the hub's, for every
  // scheme case (and the two hint cases ask for exactly what they should).
  for (const c of buildCorpus().cases.filter((x) => x.id.startsWith('scheme:'))) {
    it(`${c.id}: the "add N more" hints agree (server quote = reducer = hub module = hub bundle)`, () => {
      const h = results.get(c.id)!.hints!;
      expect(h.reducer).toEqual(h.server);
      expect(h.hub).toEqual(h.server);
      expect(h.bundle).toEqual(h.server);
    });
  }
  it('scheme:hint-*: one tee asks for one more free (then the tier); ₹2,600 asks for ₹2,400 more to the tier', () => {
    // The set hint first; the tee alone is also ₹4,001 short of the tier.
    expect(results.get('scheme:hint-bxgy-one-short')!.hints!.server).toEqual([
      { promotionId: 'p-bxgy', name: 'Buy 1 get 1', kind: 'buy_x_get_y', addQty: 1, getQty: 1, getPercent: 100 },
      {
        promotionId: 'p-tier',
        name: 'Spend ₹5,000',
        kind: 'bill_tier',
        addAmount: 4001,
        tier: { minSubtotal: 5000, type: 'percentage', value: 5 },
      },
    ]);
    expect(results.get('scheme:hint-tier')!.hints!.server).toEqual([
      {
        promotionId: 'p-tier',
        name: 'Spend ₹5,000',
        kind: 'bill_tier',
        addAmount: 2400,
        tier: { minSubtotal: 5000, type: 'percentage', value: 5 },
      },
    ]);
  });

  it('matches the frozen goldens (UPDATE_PRICING_PARITY=1 rewrites them)', () => {
    const golden = {
      $comment:
        'FND-0a pricing parity (generated by packages/domain/test/pricing-parity.test.ts): API priceSubmittedLines = domain = offline reducer = hub bundle. Frozen outputs of today; regenerate only on purpose (UPDATE_PRICING_PARITY=1).',
      kits: KITS,
      menus,
      cases: cases.map((c) => {
        const r = results.get(c.id)!;
        const hub = r.hubModule as Record<string, unknown> | undefined;
        return {
          ...c,
          api: r.api,
          reducer: r.reduced ? orderGolden(r.reduced as unknown as Record<string, unknown>) : null,
          // Equal to the reducer's order (asserted above), else the hub's
          // payload-priced fallback (what the kitchen sees), or nothing.
          hub: r.reduced ? 'same-as-reducer' : hub ? { fallback: orderGolden(hub) } : null,
          // RX-22: frozen for the hint cases only (additions, never a change).
          ...(HINT_CASES.has(c.id) && { hints: r.hints?.server ?? null }),
        };
      }),
    };
    const fixture = readFixture();
    const expected = JSON.parse(JSON.stringify(golden)) as unknown;
    if (UPDATE || !('pricingParity' in fixture)) {
      fixture.pricingParity = expected;
      writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
    }
    expect(existsSync(FIXTURE)).toBe(true);
    expect(readFixture().pricingParity).toEqual(expected);
  });
});
