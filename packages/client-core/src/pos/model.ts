import { m } from '@ocopus/i18n/messages';
import {
  isAggregatorChannel,
  isOnAccountMethod,
  type AggregatorChannel,
  type OrderTaxRegime,
} from '@ocopus/domain/browser';
import type { Schema } from '@ocopus/contract';
import {
  canAddItems,
  catalogItemNeedsPrice,
  invoiceIssued,
  menuSearchNames,
  normaliseMenuSearch,
  variantLabel,
} from '@ocopus/domain/browser';
import type { LunaLocale } from '@ocopus/i18n';
import { toMinorUnits } from '../format/money';
import { withoutLabel } from '../print/labels';
import { dailyOf } from './till';
import {
  moneyFromApi,
  parseCatalogCategories,
  parseCatalogItem,
  parseModifierGroups,
  parsePosLayout,
  parseQuickGroups,
  type CatalogCategory,
  type CatalogItem,
  type ModifierGroup,
  type PosTab,
  type QuickGroup,
} from '../catalog/model';

/**
 * POS view models (PRD 03 §6). Money is integer minor units (`bigint`, paisa
 * for INR) from the moment it leaves the API: a JSON number like `240.5` is
 * read as the decimal string `'240.50'` and scaled exactly, never added as a
 * float. The only place a minor amount turns back into a JSON number is the
 * request builder (`./cart`), because the contract types money as `number`.
 *
 * Totals are never derived here. The quote and the created order are the
 * server's figures (`PosPricing`); the client only shows them.
 */

export type MenuVersion = number;

export interface PosOption {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: bigint;
  readonly isDefault: boolean;
  /** An option switched off on the menu: shown, but it can't be picked. */
  readonly isAvailable: boolean;
}

export interface PosModifierGroup {
  readonly id: string;
  readonly name: string;
  readonly options: readonly PosOption[];
  /** Fewest options the cashier must pick (0 = optional). */
  readonly min: number;
  /** Most options allowed. */
  readonly max: number;
}

/** CAT-9: a variant (SKU) of an item: size × colour, its own price and code. */
export interface PosVariant {
  readonly id: string;
  /** Axis key → value (`{ size: 'M', colour: 'Navy' }`). */
  readonly values: Readonly<Record<string, string>>;
  /** The values in axis order (`M / Navy`). */
  readonly label: string;
  /** Its own price, else the item's. */
  readonly priceMinor: bigint;
  readonly isAvailable: boolean;
  readonly sku: string | null;
  readonly barcode: string | null;
}

export interface PosVariantAxis {
  readonly key: string;
  readonly label: string;
  /** The axis's values in the order the variants list them. */
  readonly values: readonly string[];
}

export interface PosItem {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** i18n PR 4: the menu's Hindi / Marathi names (search; KOT/KDS print them). Tiles keep `name`. */
  readonly translations?: CatalogItem['translations'];
  readonly image: string | null;
  readonly categoryId: string;
  readonly priceMinor: bigint;
  readonly isAvailable: boolean;
  readonly isVegetarian: boolean | null;
  readonly isCombo: boolean;
  readonly comboComponents: CatalogItem['comboComponents'];
  /** `false` = served without a kitchen ticket ("Instant"). */
  readonly requiresKitchen: boolean;
  readonly barcode: string | null;
  /** RX-19: the item's own SKU and style code (shop search); absent/null = none. */
  readonly sku?: string | null;
  readonly styleCode?: string | null;
  /** RX-49: the HSN/SAC code (an alteration service is SAC 9987/9988); absent/null = none. */
  readonly taxCode?: string | null;
  readonly sizes: readonly PosOption[];
  readonly spiceLevels: readonly PosOption[];
  readonly addOns: readonly PosOption[];
  readonly removals: readonly string[];
  /** Linked library groups, resolved and in order (BE-43). */
  readonly groups: readonly PosModifierGroup[];
  readonly sortOrder: number;
  /** CAT-9: the variant axes; absent/empty = no variants. */
  readonly variantAxes?: readonly PosVariantAxis[];
  /** CAT-9: non-empty = the item is sold only by variant (pick one). */
  readonly variants?: readonly PosVariant[];
}

export interface PosTabView {
  /** Stable across reloads: `all`, `favorites`, `category:<id>`, `group:<id>`. */
  readonly key: string;
  readonly label: string;
  readonly itemIds: readonly string[];
}

export interface PosMenu {
  readonly version: MenuVersion;
  /**
   * Catalog revision (BE-READ-02). A `catalog:changed` event at or below it
   * is this copy already (our own write's refetch), so it is skipped.
   */
  readonly revision: number;
  readonly currency: string;
  readonly items: readonly PosItem[];
  readonly byId: ReadonlyMap<string, PosItem>;
  /** Every option id on the menu → its price, as the server indexes them. */
  readonly optionPrices: ReadonlyMap<string, bigint>;
  readonly categories: readonly CatalogCategory[];
  readonly quickGroups: readonly QuickGroup[];
  readonly layout: readonly PosTab[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** A JSON money value → minor units, exactly (`240.5` → `24050n` for INR). */
export function minorFromApi(v: unknown, currency: string): bigint {
  const decimal = moneyFromApi(v, 4);
  if (decimal === null) return 0n;
  // `moneyFromApi(…, 4)` keeps any sub-paisa digits so a malformed price
  // fails loudly in `toMinorUnits` rather than being rounded away.
  try {
    return toMinorUnits(decimal.replace(/0+$/, '').replace(/\.$/, ''), currency);
  } catch {
    return toMinorUnits(Number(decimal).toFixed(2), currency);
  }
}

function option(o: CatalogItem['modifiers']['sizes'][number], currency: string): PosOption {
  return {
    id: o.id,
    name: o.name,
    priceMinor: minorFromApi(o.price, currency),
    isDefault: o.isDefault,
    isAvailable: o.isAvailable !== false,
  };
}

/**
 * A group's bounds exactly as the server applies them
 * (`groupSelectionBounds`): `minSelections` when set, else 1 for a required
 * group; `maxSelections` when set, else one pick for a single-select group.
 * The maximum is capped at the options there are.
 */
function groupRule(
  g: ModifierGroup,
  raw: Record<string, unknown> | undefined,
): { min: number; max: number } {
  const count = g.options.length;
  const rawMin = raw && typeof raw.minSelections === 'number' ? raw.minSelections : null;
  const rawMax = raw && typeof raw.maxSelections === 'number' ? raw.maxSelections : null;
  const max = Math.min(rawMax ?? (g.multiSelect ? count : 1), count);
  const min = Math.min(rawMin ?? (g.required ? 1 : 0), max);
  return { min, max };
}

/** RX-71: the raw items the till may show: one waiting for its first price isn't there at all. */
const tillItems = (raw: unknown): unknown[] =>
  (Array.isArray(raw) ? raw : []).filter((i) => !isRecord(i) || !catalogItemNeedsPrice(i));

/** `GET …/menu` (`MenuResponseDto`) as the till reads it. */
export function parsePosMenu(raw: Schema<'MenuResponseDto'> | unknown, currency: string): PosMenu {
  const r = isRecord(raw) ? raw : {};
  const library = parseModifierGroups(r.modifierGroups ?? []);
  const rawGroups = new Map(
    (Array.isArray(r.modifierGroups) ? r.modifierGroups : []).flatMap((g) =>
      isRecord(g) && typeof g.id === 'string' ? [[g.id, g] as const] : [],
    ),
  );
  const groupsById = new Map(
    library.map((g): [string, PosModifierGroup] => [
      g.id,
      {
        id: g.id,
        name: g.name,
        options: g.options.map((o) => option(o, currency)),
        ...groupRule(g, rawGroups.get(g.id)),
      },
    ]),
  );
  const categories = parseCatalogCategories(r.categories ?? []);
  const kitchenByCategory = new Map(categories.map((c) => [c.id, c.requiresKitchen]));
  const optionPrices = new Map<string, bigint>();
  for (const g of groupsById.values())
    for (const o of g.options) optionPrices.set(o.id, o.priceMinor);

  const items: PosItem[] = [];
  for (const rawItem of tillItems(r.items)) {
    let item: CatalogItem;
    try {
      item = parseCatalogItem(rawItem);
    } catch {
      continue;
    }
    const ownKitchen = isRecord(rawItem) ? rawItem.requiresKitchen : undefined;
    const pos: PosItem = {
      id: item.id,
      name: item.name,
      description: item.description,
      ...(item.translations && { translations: item.translations }),
      image: item.image,
      categoryId: item.categoryId,
      priceMinor: minorFromApi(item.price, currency),
      isAvailable: item.isAvailable,
      isVegetarian: item.isVegetarian,
      isCombo: item.isCombo,
      comboComponents: item.comboComponents,
      requiresKitchen:
        typeof ownKitchen === 'boolean'
          ? ownKitchen
          : (kitchenByCategory.get(item.categoryId) ?? true),
      barcode: item.barcode,
      sku: item.sku,
      styleCode: item.styleCode ?? null,
      taxCode: item.taxCode ?? null,
      sizes: item.modifiers.sizes.map((o) => option(o, currency)),
      spiceLevels: item.modifiers.spiceLevels.map((o) => option(o, currency)),
      addOns: item.modifiers.addOns.map((o) => option(o, currency)),
      removals: item.modifiers.removals,
      groups: item.modifierGroupIds.flatMap((id) => {
        const g = groupsById.get(id);
        return g && g.options.length > 0 ? [g] : [];
      }),
      sortOrder: item.sortOrder,
      ...posVariants(rawItem, item, currency),
    };
    for (const o of [...pos.sizes, ...pos.spiceLevels, ...pos.addOns]) {
      optionPrices.set(o.id, o.priceMinor);
    }
    items.push(pos);
  }
  const order = new Map(categories.map((c, i) => [c.id, i]));
  items.sort(
    (a, b) =>
      (order.get(a.categoryId) ?? 1e6) - (order.get(b.categoryId) ?? 1e6) ||
      a.sortOrder - b.sortOrder ||
      a.name.localeCompare(b.name),
  );
  return {
    version: typeof r.menuVersion === 'number' ? r.menuVersion : 0,
    revision: typeof r.revision === 'number' ? r.revision : 0,
    currency,
    items,
    byId: new Map(items.map((i) => [i.id, i])),
    optionPrices,
    categories,
    quickGroups: parseQuickGroups(r.groups ?? []),
    layout: parsePosLayout(r.posLayout ?? { tabs: [] }),
  };
}

/**
 * CAT-9: an item's variants from the wire (`items[].variants`), priced
 * (absent = the item's price) and labelled in axis order.
 */
function posVariants(
  rawItem: unknown,
  item: CatalogItem,
  currency: string,
): Pick<PosItem, 'variantAxes' | 'variants'> {
  const r = isRecord(rawItem) ? rawItem : {};
  const rawVariants = Array.isArray(r.variants) ? r.variants.filter(isRecord) : [];
  if (rawVariants.length === 0) return { variantAxes: [], variants: [] };
  const axes = (Array.isArray(r.variantAxes) ? r.variantAxes.filter(isRecord) : [])
    .filter((a) => typeof a.key === 'string')
    .map((a) => ({
      key: a.key as string,
      label: typeof a.label === 'string' ? a.label : (a.key as string),
    }));
  const variants = rawVariants
    .filter((v) => typeof v.id === 'string')
    .map((v): PosVariant & { sortOrder: number } => {
      const values: Record<string, string> = {};
      if (isRecord(v.values)) {
        for (const [k, x] of Object.entries(v.values)) if (typeof x === 'string') values[k] = x;
      }
      return {
        id: v.id as string,
        values,
        label: variantLabel({ variantAxes: axes }, { id: v.id as string, values }),
        priceMinor:
          v.price === undefined || v.price === null
            ? minorFromApi(item.price, currency)
            : minorFromApi(v.price, currency),
        isAvailable: v.isAvailable !== false,
        sku: typeof v.sku === 'string' ? v.sku : null,
        barcode: typeof v.barcode === 'string' ? v.barcode : null,
        sortOrder: typeof v.sortOrder === 'number' ? v.sortOrder : 0,
      };
    })
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map(({ sortOrder: _s, ...v }) => v);
  return {
    variantAxes: axes.map((a) => ({
      ...a,
      values: [...new Set(variants.map((v) => v.values[a.key]).filter((x): x is string => !!x))],
    })),
    variants,
  };
}

export interface PosCodeHit {
  readonly item: PosItem;
  /** The variant the code names, or null for the item itself (a style barcode). */
  readonly variantId: string | null;
}

/**
 * RX-19 (retail-plan §2.2): every scannable code on the menu → what it names,
 * built once per loaded menu (a menu is immutable: a new revision is a new
 * object, so the map is keyed on it). A variant's barcode or SKU names the
 * variant; an item's barcode or SKU names the item. On a clash the variant
 * wins over an item and the earlier item over a later one (the catalog keeps
 * codes unique per catalog; this only makes a bad import deterministic).
 * Codes are matched exactly, after trimming.
 */
const codeMaps = new WeakMap<PosMenu, ReadonlyMap<string, PosCodeHit>>();

export function posCodeMap(menu: PosMenu): ReadonlyMap<string, PosCodeHit> {
  const cached = codeMaps.get(menu);
  if (cached) return cached;
  const map = new Map<string, PosCodeHit>();
  const put = (code: string | null | undefined, hit: PosCodeHit, over: boolean) => {
    const c = code?.trim();
    if (!c) return;
    if (over || !map.has(c)) map.set(c, hit);
  };
  for (const item of menu.items) {
    put(item.barcode, { item, variantId: null }, false);
    put(item.sku, { item, variantId: null }, false);
  }
  const variantCodes = new Set<string>();
  for (const item of menu.items) {
    for (const v of item.variants ?? []) {
      for (const code of [v.barcode, v.sku]) {
        const c = code?.trim();
        if (!c || variantCodes.has(c)) continue;
        variantCodes.add(c);
        put(c, { item, variantId: v.id }, true);
      }
    }
  }
  codeMaps.set(menu, map);
  return map;
}

/** CAT-9: the item (and variant) a scanned code or typed SKU names, on the saved menu. */
export function findByCode(menu: PosMenu, code: string): PosCodeHit | null {
  const c = code.trim();
  if (!c) return null;
  return posCodeMap(menu).get(c) ?? null;
}

/** RX-19: the SKU a cart line shows on the shop till: its variant's, else the item's. */
export function lineSku(
  item: PosItem | null | undefined,
  line: { readonly variantId?: string | null },
): string | null {
  if (!item) return null;
  const v = line.variantId ? item.variants?.find((x) => x.id === line.variantId) : null;
  return v?.sku ?? item.sku ?? null;
}

/** True when tapping the item can't add it straight away (a choice is needed or offered). */
export function needsChoices(item: PosItem): boolean {
  return (
    (item.variants?.length ?? 0) > 0 ||
    item.sizes.length > 0 ||
    item.spiceLevels.length > 0 ||
    item.addOns.length > 0 ||
    item.removals.length > 0 ||
    item.groups.length > 0
  );
}

/**
 * The POS tabs (PRD 03 POS-FR-05): All, Favorites (when there are some), then
 * the saved layout, or every active category in category order when there is
 * none. Tabs pointing at a deleted category or group are skipped. Every tab
 * shares one key space, so tap, swipe and F3 move through the same list.
 */
export function posTabs(menu: PosMenu, favorites: readonly string[]): PosTabView[] {
  const visible = new Set(menu.categories.filter((c) => c.isActive).map((c) => c.id));
  const inCategory = (id: string) => menu.items.filter((i) => i.categoryId === id).map((i) => i.id);
  const tabs: PosTabView[] = [
    {
      key: 'all',
      label: m.common_all(),
      itemIds: menu.items.filter((i) => visible.has(i.categoryId)).map((i) => i.id),
    },
  ];
  const favs = favorites.filter((id) => menu.byId.has(id));
  if (favs.length > 0)
    tabs.push({ key: 'favorites', label: m.pos_tab_favourites(), itemIds: favs });
  if (menu.layout.length > 0) {
    for (const t of menu.layout) {
      if (t.type === 'category') {
        const c = menu.categories.find((x) => x.id === t.referenceId);
        if (c) tabs.push({ key: `category:${c.id}`, label: c.name, itemIds: inCategory(c.id) });
      } else {
        const g = menu.quickGroups.find((x) => x.id === t.referenceId);
        if (g) {
          tabs.push({
            key: `group:${g.id}`,
            label: g.name,
            itemIds: g.itemIds.filter((id) => menu.byId.has(id)),
          });
        }
      }
    }
  } else {
    for (const c of menu.categories) {
      if (c.isActive)
        tabs.push({ key: `category:${c.id}`, label: c.name, itemIds: inCategory(c.id) });
    }
  }
  return tabs;
}

/**
 * Name or barcode search over the loaded menu (the whole menu, not one tab).
 * Every word must be in one of the item's names: the stored one or a Hindi /
 * Marathi translation (i18n PR 4), NFC-normalised so Devanagari typed on an
 * Indic keyboard matches.
 *
 * RX-19, with `codes` (the shop till, `posLayoutFor(type).codeSearch`): an
 * exact SKU or barcode (the item's or a variant's) finds its item, and a
 * style code matches from its start, case-insensitively (`dj-2` finds
 * `DJ-24`). Code hits come first.
 */
export function searchPosItems(
  menu: PosMenu,
  query: string,
  opts: { codes?: boolean } = {},
): PosItem[] {
  const q = normaliseMenuSearch(query);
  if (!q) return [];
  const words = q.split(/\s+/);
  const raw = query.trim();
  const byName = menu.items.filter((i) => {
    if (i.barcode === raw) return true;
    const names = menuSearchNames(i);
    return names.some((n) => words.every((w) => n.includes(w)));
  });
  if (!opts.codes) return byName;
  const upper = raw.toUpperCase();
  const exact = findByCode(menu, raw)?.item ?? null;
  const styled = menu.items.filter(
    (i) => !!i.styleCode && i.styleCode.toUpperCase().startsWith(upper),
  );
  const seen = new Set<string>();
  const out: PosItem[] = [];
  for (const i of [...(exact ? [exact] : []), ...styled, ...byName]) {
    if (seen.has(i.id)) continue;
    seen.add(i.id);
    out.push(i);
  }
  return out;
}

// ── Pricing (server figures only) ───────────────────────────────────────

export interface TaxLine {
  /** `CGST`, `SGST`, `IGST`, `GST`, … */
  readonly label: string;
  readonly amountMinor: bigint;
}

export interface PosPricing {
  readonly currency: string;
  /** Σ lines, net of RX-20 line discounts. */
  readonly subtotalMinor: bigint;
  /** RX-20: Σ line discounts (`0n` = none); taken off before the bill's discount. */
  readonly lineDiscountMinor: bigint;
  /**
   * RX-21: Σ what schemes took off (`0n` = none), before line discounts.
   * The gross lines are `subtotal + lineDiscount + promotion`.
   */
  readonly promotionMinor: bigint;
  readonly discountMinor: bigint;
  readonly serviceChargeMinor: bigint;
  readonly serviceChargeRate: number | null;
  readonly deliveryFeeMinor: bigint;
  readonly taxMinor: bigint;
  readonly taxLines: readonly TaxLine[];
  /**
   * TAX-2: the part of `taxMinor` already inside the line prices
   * (tax-inclusive / MRP pricing); `0n` when every price excluded the tax.
   * Only `taxMinor − taxIncludedMinor` is added on top of the subtotal.
   */
  readonly taxIncludedMinor: bigint;
  readonly totalMinor: bigint;
  /**
   * Points paid on the bill, in money: its own discount line after the
   * coupon or manual discount and before service charge and tax (D6). `0n`
   * when none. `discountMinor` never includes it.
   */
  readonly pointsDiscountMinor: bigint;
  /** Points redeemed on the bill (0 when none). */
  readonly pointsRedeemed: number;
  /** The coupon on the bill, as the server priced it (`discountMinor` is its amount). */
  readonly coupon: PosCouponTerms | null;
}

/** `OrderCouponTermsDto`: the coupon's terms as applied to this bill. */
export interface PosCouponTerms {
  readonly code: string;
  /** `flat` | `percent` | `free_delivery` */
  readonly type: string;
  readonly value: number;
  readonly minOrderMinor: bigint;
  readonly maxDiscountMinor: bigint | null;
}

function couponTerms(raw: unknown, currency: string): PosCouponTerms | null {
  if (!isRecord(raw) || typeof raw.code !== 'string' || !raw.code) return null;
  return {
    code: raw.code,
    type: typeof raw.type === 'string' ? raw.type : '',
    value: typeof raw.value === 'number' ? raw.value : Number(raw.value) || 0,
    minOrderMinor: minorFromApi(raw.minOrderValue, currency),
    maxDiscountMinor:
      raw.maxDiscount === undefined || raw.maxDiscount === null
        ? null
        : minorFromApi(raw.maxDiscount, currency),
  };
}

/** `OrderPricingDto` (quote or order) → minor units, tax as the server's lines (POS-FR-17). */
export function parsePricing(raw: unknown, currency: string): PosPricing {
  const p = isRecord(raw) ? raw : {};
  const m = (v: unknown) => minorFromApi(v, currency);
  const breakdown = isRecord(p.taxBreakdown) ? p.taxBreakdown : null;
  const components =
    breakdown && isRecord(breakdown.componentTotals) ? breakdown.componentTotals : {};
  const taxLines = Object.entries(components)
    .map(([label, amount]) => ({ label, amountMinor: m(amount) }))
    .filter((l) => l.amountMinor !== 0n);
  const taxMinor = m(p.taxAmount);
  return {
    currency,
    subtotalMinor: m(p.subtotal),
    lineDiscountMinor: m(p.lineDiscountAmount),
    promotionMinor: m(p.promotionAmount),
    discountMinor: m(p.discountAmount),
    serviceChargeMinor: m(p.serviceCharge),
    serviceChargeRate: typeof p.serviceChargeRate === 'number' ? p.serviceChargeRate : null,
    deliveryFeeMinor: m(p.deliveryFee),
    taxMinor,
    taxLines:
      taxLines.length > 0
        ? taxLines
        : taxMinor !== 0n
          ? [{ label: 'GST', amountMinor: taxMinor }]
          : [],
    taxIncludedMinor: p.taxInclusive === true ? m(p.taxIncluded) : 0n,
    totalMinor: m(p.total),
    pointsDiscountMinor: m(p.pointsDiscount),
    pointsRedeemed:
      isRecord(p.loyaltyRedemption) && typeof p.loyaltyRedemption.points === 'number'
        ? p.loyaltyRedemption.points
        : 0,
    coupon: couponTerms(p.coupon, currency),
  };
}

// ── Orders, payments, tables, customers ─────────────────────────────────

export interface PosOrderLine {
  readonly name: string;
  readonly quantity: number;
  readonly totalMinor: bigint;
  readonly options: readonly string[];
  readonly notes: string | null;
  readonly cancelled: boolean;
  /** Skips the kitchen (bottled water): never on a KOT. */
  readonly readyToServe: boolean;
  /** RX-49: the line's id and catalog item, for an alteration ticket on it. */
  readonly id?: string;
  readonly menuItemId?: string | null;
}

/** The order has something for the kitchen to make (a live line that isn't ready to serve). */
export function hasKitchenLines(order: Pick<PosOrder, 'lines'>): boolean {
  return order.lines.some((l) => !l.cancelled && !l.readyToServe);
}

export interface PosPayment {
  readonly id: string;
  readonly paymentNumber: string;
  readonly method: string;
  readonly amountMinor: bigint;
  readonly status: string;
  readonly reference: string | null;
  readonly cashReceivedMinor: bigint | null;
  readonly changeMinor: bigint | null;
  readonly createdAt: string;
}

export interface PosOrder {
  readonly id: string;
  readonly orderNumber: string;
  /** BE-ORD-11: the day's call number; null on older orders. */
  readonly dailyNumber: number | null;
  readonly orderType: string;
  readonly status: string;
  readonly paymentStatus: string;
  readonly currency: string;
  readonly balanceDueMinor: bigint;
  readonly pricing: PosPricing;
  readonly lines: readonly PosOrderLine[];
  readonly tableNumber: string | null;
  readonly staffName: string | null;
  readonly createdAt: string;
  readonly payments: readonly PosPayment[];
  /** AG-05: the app of an app (Swiggy/Zomato) order; null on the till's own. */
  readonly channel: AggregatorChannel | null;
  readonly externalOrderId: string | null;
  /** `ecom_9_5`: the operator pays the GST (s.9(5)); no GST on the bill. */
  readonly taxRegime: OrderTaxRegime;
  /** RX-31: the bill's customer (an id only), for "On account". */
  readonly customerId?: string | null;
  /** QA-F1 (RCP-3): RX-31's on-account due date (`YYYY-MM-DD`), when the order carries one. */
  readonly dueDate?: string | null;
}

const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const sn = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export function parsePosPayment(raw: unknown, currency: string): PosPayment | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const receipt = isRecord(raw.receipt) ? raw.receipt : {};
  const details = isRecord(raw.paymentDetails) ? raw.paymentDetails : {};
  const cash = raw.cashReceived ?? details.cashReceived ?? receipt.cashReceived;
  const change = raw.change ?? receipt.change ?? details.change;
  return {
    id: raw.id,
    paymentNumber: s(raw.paymentNumber),
    method: s(raw.method),
    amountMinor: minorFromApi(raw.amount, currency),
    status: s(raw.status),
    reference: sn(raw.transactionReference) ?? sn(details.transactionReference) ?? null,
    cashReceivedMinor: cash === undefined || cash === null ? null : minorFromApi(cash, currency),
    changeMinor: change === undefined || change === null ? null : minorFromApi(change, currency),
    createdAt: s(raw.createdAt),
  };
}

/** A line's picks (size, spice level, add-ons) by name, as stored on the order. */
export function orderOptionPicks(mods: unknown): string[] {
  if (!isRecord(mods)) return [];
  const name = (o: unknown) => (isRecord(o) && typeof o.name === 'string' ? [o.name] : []);
  return [
    ...name(mods.size),
    ...name(mods.spiceLevel),
    ...(Array.isArray(mods.addOns) ? mods.addOns.flatMap(name) : []),
  ];
}

/** A line's removed ingredients ("onion"), as stored on the order. */
export function orderRemovals(mods: unknown): string[] {
  if (!isRecord(mods) || !Array.isArray(mods.removals)) return [];
  return mods.removals.filter((x): x is string => typeof x === 'string');
}

/**
 * Picks then removals as the kitchen reads them ("Large", "No onion"). The
 * "No …" words follow `locale` (default: the screen's language; i18n PR 3);
 * a printed bill passes `'en'`.
 */
export function orderOptionNames(mods: unknown, locale?: LunaLocale): string[] {
  return [...orderOptionPicks(mods), ...orderRemovals(mods).map((x) => withoutLabel(x, locale))];
}

/** `OrderDto` (create response) or the raw `GET …/orders/:id` order. */
export function parsePosOrder(raw: unknown): PosOrder {
  const r = isRecord(raw) && isRecord(raw.order) ? raw.order : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Order: missing id');
  const currency = s(r.currency) || 'INR';
  const lines = (Array.isArray(r.items) ? r.items : []).flatMap((li): PosOrderLine[] => {
    if (!isRecord(li)) return [];
    const m = isRecord(li.modifiers) ? li.modifiers : {};
    return [
      {
        name: s(li.name),
        quantity: typeof li.quantity === 'number' ? li.quantity : 1,
        totalMinor: minorFromApi(li.totalPrice ?? li.total, currency),
        options: orderOptionNames(m),
        notes: sn(m.specialInstructions) ?? sn(li.specialInstructions),
        cancelled: li.status === 'cancelled',
        readyToServe: li.readyToServe === true,
        ...(typeof li.id === 'string' && { id: li.id }),
        ...(typeof li.menuItemId === 'string' && { menuItemId: li.menuItemId }),
      },
    ];
  });
  return {
    id: r.id,
    orderNumber: s(r.orderNumber),
    dailyNumber: dailyOf(r.dailyNumber),
    orderType: s(r.orderType),
    status: s(r.status),
    paymentStatus: s(r.paymentStatus),
    currency,
    balanceDueMinor: minorFromApi(r.balanceDue, currency),
    pricing: parsePricing(r.pricing, currency),
    lines,
    tableNumber: sn(r.tableNumber),
    staffName: sn(r.staffName),
    createdAt: s(r.createdAt),
    payments: (Array.isArray(r.payments) ? r.payments : [])
      .map((p) => parsePosPayment(p, currency))
      .filter((p): p is PosPayment => p !== null),
    channel: isAggregatorChannel(r.channel) ? r.channel : null,
    externalOrderId: isAggregatorChannel(r.channel) ? sn(r.externalOrderId) : null,
    taxRegime: r.taxRegime === 'ecom_9_5' ? 'ecom_9_5' : 'regular',
    customerId: sn(r.customerId),
    dueDate: sn(r.dueDate)?.slice(0, 10) ?? null,
  };
}

/**
 * QA-F1 (RCP-3): what of the bill was put on the customer's account (RX-31),
 * in minor units; `0n` when none. Such a bill is settled but not paid: the
 * till says "On account", never "Paid".
 */
export function onAccountMinor(order: Pick<PosOrder, 'payments'>): bigint {
  return order.payments
    .filter((p) => isOnAccountMethod(p.method) && p.status !== 'failed' && p.status !== 'cancelled')
    .reduce((sum, p) => sum + p.amountMinor, 0n);
}

export interface PosTable {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly capacity: number;
  readonly status: string;
  readonly section: string | null;
  /** The seated order, from the table's live session; null when free. */
  readonly session: {
    readonly orderId: string;
    readonly orderNumber: string;
    readonly startedAt: string | null;
    /**
     * The table's running bill: money still due over the seated party's open
     * bills (QA P1-3); null when the server couldn't resolve it.
     */
    readonly totalMinor: bigint | null;
    readonly itemCount: number;
    /** Open bills on the table (absent on a seat this device made itself). */
    readonly openOrderCount?: number;
  } | null;
  /** CQ-12: QR orders waiting for staff to accept (a free table can have one); 0 when none. */
  readonly awaitingApproval: number;
}

/** `GET …/tables` → `{ tables }`. */
export function parsePosTables(raw: unknown, currency = 'INR'): PosTable[] {
  const list =
    isRecord(raw) && Array.isArray(raw.tables) ? raw.tables : Array.isArray(raw) ? raw : [];
  return list
    .flatMap((t): PosTable[] => {
      if (!isRecord(t) || typeof t.id !== 'string') return [];
      const position = isRecord(t.position) ? t.position : {};
      const session = isRecord(t.currentSession) ? t.currentSession : null;
      return [
        {
          id: t.id,
          number: s(t.tableNumber),
          name: s(t.displayName) || s(t.tableNumber),
          capacity: typeof t.capacity === 'number' ? t.capacity : 0,
          status: s(t.status) || 'available',
          section: sn(position.section),
          awaitingApproval:
            typeof t.awaitingApproval === 'number' ? Math.max(0, t.awaitingApproval) : 0,
          session:
            session && typeof session.orderId === 'string'
              ? {
                  orderId: session.orderId,
                  orderNumber: s(session.orderNumber),
                  startedAt: sn(session.startedAt),
                  totalMinor:
                    typeof session.currentTotal === 'number'
                      ? minorFromApi(session.currentTotal, currency)
                      : null,
                  itemCount: typeof session.itemCount === 'number' ? session.itemCount : 0,
                  openOrderCount:
                    typeof session.openOrderCount === 'number' ? session.openOrderCount : 0,
                }
              : null,
        },
      ];
    })
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
}

/**
 * The customer attached to the sale. Name and phone live in memory only
 * (POS-FR-14): the cart stores `customerId`, and a restored cart refetches.
 */
export interface PosCustomer {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
}

export function parsePosCustomer(raw: unknown): PosCustomer {
  const r = isRecord(raw) && isRecord(raw.customer) ? raw.customer : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Customer: missing id');
  return { id: r.id, name: s(r.name) || 'Customer', phone: sn(r.phone) };
}

/** Members a STAFF discount can be approved by (`GET …/manager-pin/approvers`). */
export interface PosApprover {
  readonly memberId: string;
  readonly name: string;
  readonly role: string;
  /** Too many wrong PINs; the server refuses this approver for a while. */
  readonly locked: boolean;
}

export function parseApprovers(raw: Schema<'ManagerApproverListResponseDto'>): PosApprover[] {
  return raw.approvers.map((a) => ({
    memberId: a.memberId,
    name: a.name || 'Manager',
    role: a.role,
    locked: a.locked,
  }));
}

/** An order the till can come back to (`GET …/orders/active`), brief §11. */
export interface PosOpenOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly orderType: string;
  readonly status: string;
  readonly paymentStatus: string;
  readonly tableNumber: string | null;
  readonly itemCount: number;
  readonly createdAt: string;
  readonly currency: string;
  readonly totalMinor: bigint;
  readonly balanceDueMinor: bigint;
  /**
   * The server takes another round (`canAddItems`): the order is `active`,
   * or the kitchen has nothing on it (only ready-to-serve lines so far).
   */
  readonly canAddRound: boolean;
}

/** `GET …/orders/active` → the unpaid ones, newest first. */
export function parseOpenOrders(raw: unknown): PosOpenOrder[] {
  const list =
    isRecord(raw) && Array.isArray(raw.orders) ? raw.orders : Array.isArray(raw) ? raw : [];
  return (
    list
      .flatMap((o): PosOpenOrder[] => {
        if (!isRecord(o) || typeof o.id !== 'string') return [];
        const currency = s(o.currency) || 'INR';
        const pricing = isRecord(o.pricing) ? o.pricing : {};
        const table = isRecord(o.table) ? o.table : null;
        const items = Array.isArray(o.items) ? o.items : [];
        return [
          {
            id: o.id,
            orderNumber: s(o.orderNumber),
            dailyNumber: dailyOf(o.dailyNumber),
            orderType: s(o.orderType),
            status: s(o.status),
            paymentStatus: s(o.paymentStatus),
            tableNumber: sn(o.tableNumber) ?? (table ? sn(table.tableNumber) : null),
            itemCount: items.filter((i) => !isRecord(i) || i.status !== 'cancelled').length,
            canAddRound: canAddItems({
              status: s(o.status),
              items: items.filter(isRecord).map((i) => ({
                status: s(i.status),
                readyToServe: i.readyToServe === true,
              })),
              invoiced: invoiceIssued({
                invoiceNumber: sn(o.invoiceNumber),
                invoicedAt: sn(o.invoicedAt),
                total: Number(pricing.total ?? 0),
                paymentStatus: s(o.paymentStatus),
              }),
            }),
            createdAt: s(o.createdAt),
            currency,
            totalMinor: minorFromApi(pricing.total, currency),
            balanceDueMinor: minorFromApi(o.balanceDue ?? pricing.total, currency),
          },
        ];
      })
      // Driven by money due, not kitchen status or a payment label (QA P0-1,
      // P1-11): a kitchen-done bill with money due stays here until it is paid;
      // a part-refunded bill with nothing due never shows at ₹0.00.
      .filter((o) => o.balanceDueMinor > 0n)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  );
}
