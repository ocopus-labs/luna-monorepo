/**
 * Storefront and QR ordering data (PRD 06 §6). The API's public responses
 * aren't typed in the contract (they return objects, not DTO classes), so
 * each one is parsed here, defensively, into the shape the pages use. Money
 * stays in major units as numbers (`formatMoney` takes them); nothing here is
 * ever summed into a total the customer is charged: totals come from the
 * server quote.
 */

import {
  DEFAULT_BUSINESS_PALETTE,
  isCheckoutMethodAccepted,
  menuNameTranslations,
  normaliseMenuTranslations,
  orderCallNumber,
  resolveStorefrontLanguages,
  type MenuNameTranslations,
  type MenuTextTranslations,
  type StorefrontLanguages,
} from '@ocopus/domain/browser';
import {
  parseGuestWeekHours,
  parsePublicSocial,
  parsePublicStorefront,
  parsePublicStorefrontTheme,
  type GuestDayHours,
  type PublicStorefront,
  type PublicStorefrontTheme,
} from './guest-page';

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : d;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = num(v, Number.NaN);
  return Number.isFinite(n) ? n : null;
};
const bool = (v: unknown): boolean => v === true;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ─────────────────────────────── Menu ───────────────────────────────

export interface MenuOptionChoice {
  readonly id: string;
  readonly name: string;
  /** i18n PR 4: the option's name in Hindi / Marathi (`localizedMenuName`). */
  readonly translations?: MenuNameTranslations;
  readonly price: number;
  readonly isAvailable: boolean;
  readonly isDefault: boolean;
}

/** One block of choices on the item sheet. */
export interface MenuOptionGroup {
  /** `size` / `spice` / `addons` for the item's own options; else the library group id. */
  readonly id: string;
  /** The library group's name; the item's own blocks (`size`/`spice`/`addons`) are named by the page. */
  readonly name: string;
  /** i18n PR 4: a library group's name in Hindi / Marathi. */
  readonly translations?: MenuNameTranslations;
  /** Which request slot the picks go to (library groups submit as add-ons). */
  readonly slot: 'size' | 'spiceLevel' | 'addOns';
  readonly min: number;
  readonly max: number;
  readonly options: readonly MenuOptionChoice[];
}

export interface MenuItem {
  readonly id: string;
  readonly categoryId: string;
  readonly name: string;
  readonly description: string;
  /** i18n PR 4: the name and description in Hindi / Marathi; the page falls back to the stored ones. */
  readonly translations?: MenuTextTranslations;
  readonly price: number;
  readonly image: string | null;
  /** `true` veg, `false` non-veg, `null` unmarked. */
  readonly veg: boolean | null;
  readonly tags: readonly string[];
  readonly isAvailable: boolean;
  readonly avgRating: number | null;
  readonly reviewCount: number;
  /** CX8: "92% liked" (stars 4+ and thumbs up), whole percent; null with no ratings. */
  readonly likedPercent: number | null;
  readonly groups: readonly MenuOptionGroup[];
  /** Free-text removals the item offers ("onion"). */
  readonly removals: readonly string[];
}

export interface StoreMenuCategory {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** i18n PR 4: the name and description in Hindi / Marathi. */
  readonly translations?: MenuTextTranslations;
  readonly items: readonly MenuItem[];
}

export interface StoreMenu {
  readonly categories: readonly StoreMenuCategory[];
}

function parseChoices(list: unknown): MenuOptionChoice[] {
  return arr(list)
    .map((o) => {
      const r = obj(o);
      const translations = menuNameTranslations(r.translations);
      return {
        id: str(r.id),
        name: str(r.name),
        price: num(r.price),
        isAvailable: r.isAvailable !== false,
        isDefault: bool(r.isDefault),
        ...(translations && { translations }),
      };
    })
    .filter((o) => o.id && o.name);
}

/** Tenant JSON → translations, or nothing (never a shape the page didn't check). */
function textTranslations(raw: unknown): { translations?: MenuTextTranslations } {
  const translations = normaliseMenuTranslations(raw, { description: true });
  return translations ? { translations } : {};
}

function parseGroups(item: Json): MenuOptionGroup[] {
  const own = obj(item.modifiers);
  const groups: MenuOptionGroup[] = [];
  const sizes = parseChoices(own.sizes);
  if (sizes.length) {
    groups.push({ id: 'size', name: 'Size', slot: 'size', min: 1, max: 1, options: sizes });
  }
  const spice = parseChoices(own.spiceLevels);
  if (spice.length) {
    groups.push({
      id: 'spice',
      name: 'Spice level',
      slot: 'spiceLevel',
      min: 0,
      max: 1,
      options: spice,
    });
  }
  const addOns = parseChoices(own.addOns);
  if (addOns.length) {
    groups.push({
      id: 'addons',
      name: 'Add-ons',
      slot: 'addOns',
      min: 0,
      max: addOns.length,
      options: addOns,
    });
  }
  for (const g of arr(item.modifierGroups)) {
    const r = obj(g);
    const options = parseChoices(r.options);
    if (!options.length) continue;
    const required = bool(r.required);
    const multi = bool(r.multiSelect);
    const min = num(r.minSelections, required ? 1 : 0);
    const max = num(r.maxSelections, multi ? options.length : 1);
    const translations = menuNameTranslations(r.translations);
    groups.push({
      id: str(r.id),
      name: str(r.name),
      ...(translations && { translations }),
      slot: 'addOns',
      min,
      max: Math.max(1, Math.min(max, options.length)),
      options,
    });
  }
  return groups;
}

export function parseStoreMenu(raw: unknown): StoreMenu {
  const categories = arr(obj(raw).categories).map((c) => {
    const cat = obj(c);
    const id = str(cat.id);
    return {
      id,
      name: str(cat.name),
      description: str(cat.description),
      ...textTranslations(cat.translations),
      items: arr(cat.items).map((i): MenuItem => {
        const item = obj(i);
        const own = obj(item.modifiers);
        return {
          id: str(item.id),
          categoryId: str(item.categoryId, id),
          name: str(item.name),
          description: str(item.description),
          ...textTranslations(item.translations),
          price: num(item.price),
          image: strOrNull(item.image),
          veg: typeof item.isVeg === 'boolean' ? item.isVeg : null,
          tags: arr(item.tags).filter((t): t is string => typeof t === 'string'),
          isAvailable: item.isAvailable !== false,
          avgRating: typeof item.avgRating === 'number' ? item.avgRating : null,
          reviewCount: num(item.reviewCount),
          likedPercent: (() => {
            const v = numOrNull(item.likedPercent);
            return v !== null && v >= 0 && v <= 100 ? Math.round(v) : null;
          })(),
          groups: parseGroups(item),
          removals: arr(own.removals).filter((t): t is string => typeof t === 'string'),
        };
      }),
    };
  });
  return { categories: categories.filter((c) => c.items.length > 0) };
}

// ─────────────────────────── Business home (CX1/CX2) ───────────────────────────

/** A home action (`GET public/business/:slug/home` → `home.actions`). */
export type StoreHomeAction = 'order' | 'menu' | 'book' | 'reviews' | 'call' | 'directions';
const HOME_ACTIONS: readonly StoreHomeAction[] = ['order', 'menu', 'book', 'reviews', 'call', 'directions'];

/**
 * The business home on the guest host (consumer-pages-plan v2 §4, CX2):
 * who the business is, open or closed, whether it takes orders online, what
 * `/<slug>` opens and which actions the home offers. Works with online
 * ordering off; the page reads nothing else to render the home.
 */
export interface StoreHome {
  readonly business: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly type: string;
    readonly logo: string | null;
    readonly currency: string;
    readonly timezone: string;
    readonly palette: string;
  };
  readonly store: StoreState & { readonly hoursConfigured: boolean };
  readonly ordering: {
    readonly enabled: boolean;
    readonly acceptsDelivery: boolean;
    readonly acceptsTakeaway: boolean;
  };
  /** `landing` is already resolved by the API: `order` only when ordering is on. */
  readonly home: { readonly landing: 'home' | 'order'; readonly actions: readonly StoreHomeAction[] };
  readonly reviews: {
    readonly public: boolean;
    readonly dishRatings: boolean;
    /** CX8: the rating line ("4.6 · 132 verified visits"); null unless public. */
    readonly summary: { readonly average: number | null; readonly count: number } | null;
  };
  readonly storefront: PublicStorefront;
  /** Opening hours, Monday first; null when hidden or never saved. */
  readonly hours: readonly GuestDayHours[] | null;
  /** MAP-4: the brand, when this is one of its outlets (`fetchGuestOutlets` lists them). */
  readonly brand: { readonly name: string } | null;
}

export function parseStoreHome(raw: unknown): StoreHome {
  const r = obj(raw);
  const b = obj(r.business);
  const s = obj(r.store);
  const o = obj(r.ordering);
  const h = obj(r.home);
  const rv = obj(r.reviews);
  const palette = str(b.palette, DEFAULT_BUSINESS_PALETTE);
  const enabled = bool(o.enabled);
  const actions = arr(h.actions).filter((a): a is StoreHomeAction =>
    HOME_ACTIONS.includes(a as StoreHomeAction),
  );
  return {
    business: {
      id: str(b.id),
      name: str(b.name),
      slug: str(b.slug),
      type: str(b.type, 'restaurant'),
      logo: strOrNull(b.logo),
      currency: str(b.currency, 'INR'),
      timezone: str(b.timezone, 'Asia/Kolkata'),
      palette,
    },
    store: {
      isOpen: s.isOpen !== false,
      nextOpenAt: strOrNull(s.nextOpenAt),
      closesAt: strOrNull(s.closesAt),
      hoursConfigured: bool(s.hoursConfigured),
    },
    ordering: {
      enabled,
      acceptsDelivery: enabled && bool(o.acceptsDelivery),
      acceptsTakeaway: enabled && bool(o.acceptsTakeaway),
    },
    home: {
      // Never `order` without ordering: the home is the page that can't dead-end.
      landing: h.landing === 'order' && enabled ? 'order' : 'home',
      actions: enabled ? actions : actions.filter((a) => a !== 'order'),
    },
    reviews: {
      public: bool(rv.public),
      dishRatings: bool(rv.public) && bool(rv.dishRatings),
      summary:
        bool(rv.public) && rv.summary && typeof rv.summary === 'object'
          ? { average: numOrNull(obj(rv.summary).average), count: Math.max(0, Math.round(num(obj(rv.summary).count))) }
          : null,
    },
    storefront: parsePublicStorefront(r.storefront, palette),
    hours: parseGuestWeekHours(r.businessHours),
    brand: parseBrand(r.brand),
  };
}

/** MAP-4: the brand a business belongs to, or null. */
function parseBrand(raw: unknown): { name: string } | null {
  const name = str(obj(raw).name);
  return name ? { name } : null;
}

/** One dish for its own page (`GET public/business/:slug/item/:itemId`). */
export interface StoreItem {
  readonly item: MenuItem;
  readonly category: Omit<StoreMenuCategory, 'items'>;
}

/** The dish in the menu's item shape (same parse as the menu), or null when it isn't one. */
export function parseStoreItem(raw: unknown): StoreItem | null {
  const r = obj(raw);
  const category = obj(r.category);
  const menu = parseStoreMenu({ categories: [{ ...category, items: [r.item] }] });
  const cat = menu.categories[0];
  const item = cat?.items[0];
  if (!cat || !item?.id || !item.name) return null;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the category without its items
  const { items: _items, ...rest } = cat;
  return { item, category: rest };
}

// ─────────────────────────────── Config ───────────────────────────────

export interface StoreState {
  readonly isOpen: boolean;
  readonly nextOpenAt: string | null;
  readonly closesAt: string | null;
}

export type OnlineOrderType = 'takeaway' | 'delivery';

export interface StoreConfig {
  readonly business: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly logo: string | null;
    readonly description: string;
    readonly currency: string;
    readonly timezone: string;
    readonly palette: string;
  };
  readonly store: StoreState;
  readonly orderTypes: readonly OnlineOrderType[];
  readonly minOrderAmount: number;
  readonly acceptedPaymentMethods: readonly string[];
  readonly estimatedPrepTime: number;
  readonly authEnabled: boolean;
  readonly requirePhoneVerification: boolean;
  /** CX7: guests can verify a phone here (SMS is set up), so COD can offer it. */
  readonly phoneSignIn: boolean;
  readonly hasDeliveryZones: boolean;
  /**
   * CX5/CX7: the owner's delivery rules the storefront explains (free-above
   * hint, COD messages); null when delivery is off.
   */
  readonly delivery: StoreDeliveryRules | null;
  readonly gateways: {
    readonly stripe: {
      readonly enabled: boolean;
      readonly publishableKey: string | null;
      readonly test: boolean;
    };
    readonly razorpay: {
      readonly enabled: boolean;
      readonly keyId: string | null;
      readonly test: boolean;
    };
    readonly dodo: { readonly enabled: boolean };
  };
  /** Guest page look, info and links (GC1); defaults on an older API. */
  readonly storefront: PublicStorefront;
  /** Opening hours for the info sheet, Monday first; null when none are saved. */
  readonly hours: readonly GuestDayHours[] | null;
}

export interface StoreDeliveryRules {
  /** Free delivery from this items amount (after coupon); null = never. */
  readonly freeAbove: number | null;
  /** Cash on delivery only up to this total; null = no cap. */
  readonly codCap: number | null;
  readonly codNeedsVerifiedPhone: boolean;
  readonly firstOrderPrepaid: boolean;
}

export function parseStoreConfig(raw: unknown): StoreConfig {
  const r = obj(raw);
  const b = obj(r.business);
  const s = obj(r.store);
  const o = obj(r.onlineOrdering);
  const g = obj(r.paymentGateways);
  const stripe = obj(g.stripe);
  const rzp = obj(g.razorpay);
  const orderTypes: OnlineOrderType[] = [];
  if (o.acceptsTakeaway !== false) orderTypes.push('takeaway');
  if (o.acceptsDelivery === true) orderTypes.push('delivery');
  return {
    business: {
      id: str(b.id),
      name: str(b.name),
      slug: str(b.slug),
      logo: strOrNull(b.logo),
      description: str(b.description),
      currency: str(b.currency, 'INR'),
      timezone: str(b.timezone, 'Asia/Kolkata'),
      palette: str(b.palette, DEFAULT_BUSINESS_PALETTE),
    },
    store: {
      isOpen: s.isOpen !== false,
      nextOpenAt: strOrNull(s.nextOpenAt),
      closesAt: strOrNull(s.closesAt),
    },
    orderTypes,
    minOrderAmount: num(o.minOrderAmount),
    acceptedPaymentMethods: arr(o.acceptedPaymentMethods).filter(
      (m): m is string => typeof m === 'string',
    ),
    estimatedPrepTime: num(o.estimatedPrepTime, 20),
    authEnabled: bool(o.authEnabled),
    requirePhoneVerification: bool(o.requirePhoneVerification),
    phoneSignIn: bool(o.phoneSignIn),
    hasDeliveryZones: arr(r.deliveryZones).length > 0,
    delivery: r.delivery
      ? {
          freeAbove: numOrNull(obj(r.delivery).freeAbove),
          codCap: numOrNull(obj(r.delivery).codCap),
          codNeedsVerifiedPhone: obj(r.delivery).codNeedsVerifiedPhone !== false,
          firstOrderPrepaid: bool(obj(r.delivery).firstOrderPrepaid),
        }
      : null,
    gateways: {
      stripe: {
        enabled: bool(stripe.enabled) && !!strOrNull(stripe.publishableKey),
        publishableKey: strOrNull(stripe.publishableKey),
        test: stripe.mode !== 'live',
      },
      razorpay: {
        enabled: bool(rzp.enabled) && !!strOrNull(rzp.keyId),
        keyId: strOrNull(rzp.keyId),
        test: rzp.mode !== 'live',
      },
      dodo: { enabled: bool(obj(g.dodo).enabled) },
    },
    storefront: parsePublicStorefront(r.storefront, str(b.palette, DEFAULT_BUSINESS_PALETTE)),
    hours: parseGuestWeekHours(r.businessHours),
  };
}

/** A way to pay at the storefront checkout; `value` is the checkout's `paymentMethod`. */
export interface CheckoutPaymentOption {
  readonly value: 'razorpay' | 'dodo' | 'cash' | 'upi' | 'card';
  readonly label: string;
  readonly description: string;
}

/**
 * The checkout's payment choices. The owner's settings speak in `cash` /
 * `online` / `card`; "Pay online" is offered when the store accepts `online`
 * and the business's own Razorpay keys are connected (no platform fallback),
 * and it places with `paymentMethod: 'razorpay'` (`isCheckoutMethodAccepted`).
 */
export function checkoutPaymentOptions(
  config: Pick<StoreConfig, 'acceptedPaymentMethods' | 'gateways'>,
  isDelivery: boolean,
): CheckoutPaymentOption[] {
  const opts: CheckoutPaymentOption[] = [];
  const accepted = config.acceptedPaymentMethods;
  if (config.gateways.razorpay.enabled && isCheckoutMethodAccepted(accepted, 'razorpay')) {
    opts.push({
      value: 'razorpay',
      label: 'Pay online',
      description: `UPI, cards and netbanking${config.gateways.razorpay.test ? ' · test mode' : ''}`,
    });
  }
  if (config.gateways.dodo.enabled && isCheckoutMethodAccepted(accepted, 'dodo')) {
    opts.push({ value: 'dodo', label: 'Pay with card', description: 'Secure hosted checkout' });
  }
  opts.push(...inPersonOptions(accepted, isDelivery));
  return opts;
}

/** The in-person methods in checkout order, with their pickup / delivery names. */
const IN_PERSON: readonly {
  readonly value: 'cash' | 'upi' | 'card';
  readonly pickup: string;
  readonly delivery: string;
  readonly description: string;
}[] = [
  { value: 'cash', pickup: 'Pay at pickup', delivery: 'Pay on delivery', description: 'Cash or UPI to the restaurant' },
  { value: 'upi', pickup: 'UPI at pickup', delivery: 'UPI on delivery', description: 'Scan the restaurant’s UPI QR when you pay' },
  { value: 'card', pickup: 'Card at pickup', delivery: 'Card on delivery', description: 'Pay by card when you get your order' },
];

/**
 * Cash, UPI to the business's own QR and a card, each paid when the order is
 * collected or delivered (CQ-15): one option per method the owner accepts.
 * Staff open the payment on that tender (UPI shows the QR for the exact
 * amount). With UPI its own choice, cash says "cash".
 */
function inPersonOptions(accepted: readonly string[], isDelivery: boolean): CheckoutPaymentOption[] {
  const upi = accepted.includes('upi');
  return IN_PERSON.filter((m) => accepted.includes(m.value)).map((m) => ({
    value: m.value,
    label: isDelivery ? m.delivery : m.pickup,
    description: m.value === 'cash' && upi ? 'Cash to the restaurant' : m.description,
  }));
}

/** A checkout option paid in person, not online now: the order is placed and the guest pays later. */
export function paysInPerson(value: string): boolean {
  return IN_PERSON.some((m) => m.value === value);
}

/** QR self-order business info (`GET /public/order/:slug`). */
export interface TableInfo {
  readonly business: StoreConfig['business'];
  readonly upi: boolean;
  readonly dodo: boolean;
  /** `null` when no table was asked about. */
  readonly table: {
    readonly tableNumber: string;
    readonly valid: boolean;
    /** Seated by staff (BE-OO-25); false = "Ask a staff member to seat you". */
    readonly seated: boolean;
    /** The table PIN is needed to order (BE-OO-26). */
    readonly pinRequired: boolean;
    /** QR ordering paused on this table after spam (BE-OO-29). */
    readonly paused: boolean;
  } | null;
  /** Guest page look, info and links for the QR page (GC1); defaults on an older API. */
  readonly storefront: PublicStorefront;
  /** Opening hours for the info sheet, Monday first; null when none are saved. */
  readonly hours: readonly GuestDayHours[] | null;
}

export function parseTableInfo(raw: unknown): TableInfo {
  const r = obj(raw);
  const b = obj(r.business);
  const pm = obj(b.paymentMethods);
  const t = r.table ? obj(r.table) : null;
  return {
    business: {
      id: str(b.id),
      name: str(b.name),
      slug: str(b.slug),
      logo: strOrNull(b.logo),
      description: str(b.description),
      currency: str(b.currency, 'INR'),
      // Sent with the hours (GC2) when the info sheet shows them.
      timezone: str(r.timezone, 'Asia/Kolkata'),
      palette: str(b.palette, DEFAULT_BUSINESS_PALETTE),
    },
    upi: bool(pm.upi),
    dodo: bool(pm.dodo),
    table: t
      ? {
          tableNumber: str(t.tableNumber),
          valid: t.status === 'ok',
          seated: t.seated !== false,
          pinRequired: t.pinRequired === true,
          paused: t.paused === true,
        }
      : null,
    storefront: parsePublicStorefront(r.storefront, str(b.palette, DEFAULT_BUSINESS_PALETTE)),
    hours: parseGuestWeekHours(r.businessHours),
  };
}

// ─────────────────────────────── Quote ───────────────────────────────

export interface QuotePricing {
  readonly subtotal: number;
  readonly discountAmount: number;
  readonly serviceCharge: number;
  readonly taxAmount: number;
  /**
   * TAX-2: the part of `taxAmount` already inside the menu prices (0 when
   * prices exclude GST); only `taxAmount − taxIncluded` is added.
   */
  readonly taxIncluded: number;
  readonly deliveryFee: number;
  readonly total: number;
}

export interface QuoteBlocker {
  readonly code: string;
  readonly message: string;
  readonly details: Json;
}

export type QuoteCoupon =
  | {
      readonly code: string;
      readonly applied: true;
      readonly discountAmount: number;
      readonly freeDelivery: boolean;
      readonly description: string | null;
      readonly checkedAtPlace: boolean;
    }
  | { readonly code: string; readonly applied: false; readonly reason: string };

export interface StoreQuote {
  readonly currency: string;
  readonly lines: readonly {
    readonly index: number;
    readonly unitPrice: number;
    readonly totalPrice: number;
  }[];
  readonly pricing: QuotePricing;
  readonly coupon: QuoteCoupon | null;
  readonly delivery: {
    readonly zoneName: string | null;
    readonly fee: number;
    readonly feeWaived: boolean;
    readonly estimatedMinutes: number | null;
    /** CX5: the free-delivery threshold and whether this cart reached it. */
    readonly freeAbove: number | null;
    readonly freeAboveApplied: boolean;
    /** CX5: when it should arrive (ISO window), from now. */
    readonly eta: { readonly from: string; readonly to: string } | null;
    /** Straight-line km from the outlet (one decimal), when a band priced it. */
    readonly distanceKm: number | null;
  } | null;
  /**
   * CX5: whether "pay on delivery / pickup" is open for this cart, and why
   * not (`COD_ABOVE_CAP`, `COD_NEEDS_VERIFIED_PHONE`, …). Null on an older API.
   */
  readonly cod: { readonly available: boolean; readonly reason: string | null; readonly codCap: number | null } | null;
  readonly blockers: readonly QuoteBlocker[];
  readonly canPlace: boolean;
}

/**
 * "Add ₹X more for free delivery" (plan §6.1): how much more the items
 * (after the coupon) need to reach the free-delivery threshold, or null when
 * there is none, it's already free, or the fee is nothing anyway. Measured
 * exactly as the quote's free-above rule is (`subtotal − discountAmount`),
 * and the words say so ("counted after offers", QA-8 P3-2). The delivery
 * check's `freeDelivery` only shows before a quote exists, when there is no
 * discount yet (`deliveryFeeShown`).
 */
export function freeDeliveryShortBy(quote: StoreQuote | null): number | null {
  const d = quote?.delivery;
  if (!quote || !d || d.freeAbove === null || d.freeAboveApplied || d.feeWaived || !(d.fee > 0)) return null;
  const items = quote.pricing.subtotal - quote.pricing.discountAmount;
  const short = Math.round((d.freeAbove - items) * 100) / 100;
  return short > 0 ? short : null;
}

export function parseStorePricing(raw: unknown): QuotePricing {
  const p = obj(raw);
  return {
    subtotal: num(p.subtotal),
    discountAmount: num(p.discountAmount),
    serviceCharge: num(p.serviceCharge),
    taxAmount: num(p.taxAmount),
    taxIncluded: num(p.taxIncluded),
    deliveryFee: num(p.deliveryFee),
    total: num(p.total),
  };
}

export function parseStoreQuote(raw: unknown): StoreQuote {
  const r = obj(raw);
  const c = r.coupon ? obj(r.coupon) : null;
  const d = r.delivery ? obj(r.delivery) : null;
  return {
    currency: str(r.currency, 'INR'),
    lines: arr(r.lines).map((l) => {
      const x = obj(l);
      return { index: num(x.index), unitPrice: num(x.unitPrice), totalPrice: num(x.totalPrice) };
    }),
    pricing: parseStorePricing(r.pricing),
    coupon: c
      ? c.applied === true
        ? {
            code: str(c.code),
            applied: true,
            discountAmount: num(c.discountAmount),
            freeDelivery: bool(c.freeDelivery),
            description: strOrNull(c.description),
            checkedAtPlace: bool(c.checkedAtPlace),
          }
        : { code: str(c.code), applied: false, reason: str(c.reason, 'This code can’t be used') }
      : null,
    delivery: d
      ? {
          zoneName: strOrNull(d.zoneName),
          fee: num(d.fee),
          feeWaived: bool(d.feeWaived),
          estimatedMinutes: typeof d.estimatedMinutes === 'number' ? d.estimatedMinutes : null,
          freeAbove: numOrNull(d.freeAbove),
          freeAboveApplied: bool(d.freeAboveApplied),
          eta: parseWindow({ from: d.etaFrom, to: d.etaTo }),
          distanceKm: numOrNull(d.distanceKm),
        }
      : null,
    cod: r.cod
      ? {
          available: obj(r.cod).available !== false,
          reason: strOrNull(obj(r.cod).reason),
          codCap: numOrNull(obj(r.cod).codCap),
        }
      : null,
    blockers: arr(r.blockers).map((b) => {
      const x = obj(b);
      return { code: str(x.code), message: str(x.message), details: obj(x.details) };
    }),
    canPlace: r.canPlace !== false && arr(r.blockers).length === 0,
  };
}

// ─────────────────────────────── Placed order / tracker ───────────────────────────────

export interface PlacedOrder {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly trackingToken: string;
  readonly total: number;
  readonly replay: boolean;
}

export function parsePlaced(raw: unknown): PlacedOrder {
  const r = obj(raw);
  const o = obj(r.order);
  return {
    orderId: str(o.id),
    orderNumber: str(o.orderNumber),
    dailyNumber: typeof o.dailyNumber === 'number' ? o.dailyNumber : null,
    trackingToken: str(r.trackingToken),
    total: num(obj(o.pricing).total),
    replay: r.idempotentReplay === true,
  };
}

export interface TrackedLine {
  readonly name: string;
  /** i18n PR 4: the menu's Hindi / Marathi names when the line was placed. */
  readonly translations?: MenuNameTranslations;
  readonly quantity: number;
  readonly totalPrice: number;
  readonly options: string;
  readonly cancelled: boolean;
}

export interface TrackedInvoice {
  readonly number: string;
  /** ISO invoice date. */
  readonly invoicedAt: string;
  /** ISO time of supply when earlier than the invoice (taken offline), else null. */
  readonly suppliedAt: string | null;
  readonly legalName: string | null;
  readonly gstin: string | null;
  readonly address: string | null;
}

/** A refund staff recorded on an order (CX4): the amount and when it started. */
export interface TrackedRefund {
  readonly amount: number;
  /** ISO time the first refund was recorded. */
  readonly startedAt: string;
  /** Every refund reached the gateway / was handed back (else some are still going). */
  readonly completed: boolean;
}

function parseRefund(v: unknown): TrackedRefund | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Json;
  const amount = num(r.amount);
  const startedAt = str(r.startedAt);
  return amount > 0 && startedAt ? { amount, startedAt, completed: bool(r.completed) } : null;
}

/** A `{lat, lng}` in range, else null. */
export function parsePoint(v: unknown): { lat: number; lng: number } | null {
  const a = v ? obj(v) : null;
  const lat = a ? numOrNull(a.lat) : null;
  const lng = a ? numOrNull(a.lng) : null;
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

function parseWindow(v: unknown): { from: string; to: string } | null {
  if (!v || typeof v !== 'object') return null;
  const w = v as Json;
  const from = str(w.from);
  const to = str(w.to);
  return from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to)) ? { from, to } : null;
}

export interface TrackedOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  /** The number on the receipt and the order board (D7, BE-PUB-07). */
  readonly callNumber: string;
  /** When it last became ready, else null. */
  readonly readyAt: string | null;
  /** "Ready by" for a counter order still being made (BE-PUB-07), else null. */
  readonly estimatedReadyAt: string | null;
  /** When a completed order was completed, else null. */
  readonly completedAt: string | null;
  readonly status: string;
  readonly paymentStatus: string;
  readonly awaitingConfirmation: boolean;
  readonly currency: string;
  readonly balanceDue: number;
  readonly orderType: string;
  /** `customer_qr` for a table-QR order (paid at the end), `online`, … */
  readonly orderSource: string;
  readonly paymentMethod: string | null;
  readonly tableNumber: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly cancelledBy: 'customer' | 'system' | 'restaurant' | null;
  readonly feedbackSubmitted: boolean;
  /** CX8: the order can be reviewed now (done, within 30 days); the sheet reads the rest. */
  readonly canReview: boolean;
  readonly canCancel: boolean;
  readonly canPayOnline: boolean;
  /** Table QR, once accepted, with the business's UPI set up (WEB-QR-02). */
  readonly canPayUpi: boolean;
  readonly canSelfReport: boolean;
  /** QA-5: "Pay the rider ₹X" on a cash-on-delivery order until it is delivered. */
  readonly payRider: boolean;
  /** QA-5: after a failed delivery, `pickup` (collect it), else null (the restaurant decides). */
  readonly deliveryResolution: string | null;
  readonly expired: boolean;
  readonly expiresAt: string | null;
  readonly isTerminal: boolean;
  readonly deliveryTrackingToken: string | null;
  /** The drop area (~110 m), for the tracker map; delivery only. */
  readonly deliveryArea: { readonly lat: number; readonly lng: number } | null;
  readonly deliveryEstimatedMinutes: number | null;
  /** CX4: when a delivery should arrive, as a window (ISO ends), else null. */
  readonly deliveryEta: { readonly from: string; readonly to: string } | null;
  /** CX7: the delivery's own status (`pending`, `assigned`, `picked_up`, `in_transit`, …). */
  readonly deliveryStatus: string | null;
  /** CX7: the outlet pin, when the owner shows their map; delivery only. */
  readonly outlet: { readonly lat: number; readonly lng: number } | null;
  /**
   * CX7: the rider's shared point, only while on the way and fresh. CX8:
   * rounded to ~100 m by the API, and null near the drop pin (see below).
   */
  readonly riderLocation: { readonly lat: number; readonly lng: number; readonly at: string } | null;
  /** CX8: the rider is within ~150 m of the drop pin: show "Arriving", no dot. */
  readonly riderArriving: boolean;
  /**
   * CX4: money going back once staff recorded a refund on a paid order
   * ("Refund of ₹X started"), else null. The guest never starts one.
   */
  readonly refund: TrackedRefund | null;
  readonly courier: { readonly name: string; readonly phone: string | null } | null;
  /**
   * QA P2-6: a table-QR order's whole table bill (money due over every open
   * order on the table, and how many); null elsewhere.
   */
  readonly tableBill: { readonly balanceDue: number; readonly orders: number } | null;
  readonly pricing: QuotePricing;
  readonly lines: readonly TrackedLine[];
  /**
   * OFF-05a: the tax invoice once issued (a sale taken offline is invoiced
   * when it syncs; its capture time is the date of supply). Null before.
   */
  readonly invoice: TrackedInvoice | null;
  readonly business: {
    readonly name: string;
    readonly slug: string;
    readonly logo: string | null;
    readonly palette: string;
    /** IANA zone for clock times (Asia/Kolkata when unset, D19). */
    readonly timezone: string;
    /** The business shows a public order board ("It's on the screen too"). */
    readonly hasPublicBoard: boolean;
  } | null;
  /** The guest page theme and social links (GC1). */
  readonly storefront: Pick<PublicStorefront, 'theme' | 'social' | 'languages'>;
}

/** "Large · Cheese · no onion" for a stored order line. */
export function optionsSummary(modifiers: unknown): string {
  const m = obj(modifiers);
  const parts: string[] = [];
  const name = (o: unknown) => str(obj(o).name);
  if (m.size) parts.push(name(m.size));
  if (m.spiceLevel) parts.push(name(m.spiceLevel));
  for (const a of arr(m.addOns)) parts.push(name(a));
  for (const r of arr(m.removals)) if (typeof r === 'string') parts.push(`no ${r}`);
  return parts.filter(Boolean).join(' · ');
}

export function parseTrackedOrder(raw: unknown): TrackedOrder {
  const r = obj(raw);
  const o = obj(r.order);
  const b = r.business ? obj(r.business) : null;
  const by = o.cancelledBy;
  return {
    id: str(o.id),
    orderNumber: str(o.orderNumber),
    dailyNumber: typeof o.dailyNumber === 'number' ? o.dailyNumber : null,
    callNumber:
      str(o.callNumber) ||
      orderCallNumber(str(o.orderNumber), typeof o.dailyNumber === 'number' ? o.dailyNumber : null),
    readyAt: strOrNull(o.readyAt),
    estimatedReadyAt: strOrNull(o.estimatedReadyAt),
    completedAt: strOrNull(o.completedAt),
    status: str(o.status),
    paymentStatus: str(o.paymentStatus, 'pending'),
    awaitingConfirmation: bool(o.paymentAwaitingVerification),
    currency: str(o.currency, 'INR'),
    balanceDue: num(o.balanceDue),
    orderType: str(o.orderType),
    orderSource: str(o.orderSource),
    paymentMethod: strOrNull(o.paymentMethod),
    tableNumber: strOrNull(o.tableNumber),
    createdAt: str(o.createdAt),
    updatedAt: str(o.updatedAt),
    cancelledBy: by === 'customer' || by === 'system' || by === 'restaurant' ? by : null,
    feedbackSubmitted: bool(o.feedbackSubmitted),
    canReview: bool(o.canReview),
    canCancel: bool(o.canCancel),
    canPayOnline: bool(o.canPayOnline),
    canPayUpi: bool(o.canPayUpi),
    canSelfReport: bool(o.canSelfReport),
    payRider: bool(o.payRider),
    deliveryResolution: typeof o.deliveryResolution === 'string' && o.deliveryResolution ? o.deliveryResolution : null,
    expired: bool(o.expired),
    expiresAt: strOrNull(o.expiresAt),
    isTerminal: bool(o.isTerminal),
    deliveryTrackingToken: strOrNull(o.deliveryTrackingToken),
    tableBill: o.tableBill
      ? { balanceDue: num(obj(o.tableBill).balanceDue), orders: num(obj(o.tableBill).orders) }
      : null,
    deliveryArea: (() => {
      const a = o.deliveryArea ? obj(o.deliveryArea) : null;
      const lat = a ? numOrNull(a.lat) : null;
      const lng = a ? numOrNull(a.lng) : null;
      return lat !== null && lng !== null ? { lat, lng } : null;
    })(),
    deliveryEstimatedMinutes: numOrNull(o.deliveryEstimatedMinutes),
    deliveryEta: parseWindow(o.deliveryEta),
    deliveryStatus: strOrNull(o.deliveryStatus),
    outlet: parsePoint(o.outlet),
    riderLocation: (() => {
      const p = parsePoint(o.riderLocation);
      const at = o.riderLocation ? strOrNull(obj(o.riderLocation).at) : null;
      return p && at ? { ...p, at } : null;
    })(),
    riderArriving: bool(o.riderArriving),
    refund: parseRefund(o.refund),
    // An empty name = the page's own "Your rider".
    courier: o.courier
      ? { name: str(obj(o.courier).name), phone: strOrNull(obj(o.courier).phone) }
      : null,
    pricing: parseStorePricing(o.pricing),
    invoice: (() => {
      const v = o.invoice ? obj(o.invoice) : null;
      if (!v || !str(v.number) || !str(v.invoicedAt)) return null;
      return {
        number: str(v.number),
        invoicedAt: str(v.invoicedAt),
        suppliedAt: strOrNull(v.suppliedAt),
        legalName: strOrNull(v.legalName),
        gstin: strOrNull(v.gstin),
        address: strOrNull(v.address),
      };
    })(),
    lines: arr(o.items).map((i) => {
      const x = obj(i);
      const translations = menuNameTranslations(x.translations);
      return {
        name: str(x.name),
        ...(translations && { translations }),
        quantity: num(x.quantity, 1),
        totalPrice: num(x.totalPrice),
        options: optionsSummary(x.modifiers),
        cancelled: x.status === 'cancelled',
      };
    }),
    business: b
      ? {
          name: str(b.name),
          slug: str(b.slug),
          logo: strOrNull(b.logo),
          palette: str(b.palette, DEFAULT_BUSINESS_PALETTE),
          timezone: str(b.timezone) || 'Asia/Kolkata',
          hasPublicBoard: bool(b.hasPublicBoard),
        }
      : null,
    storefront: {
      theme: parsePublicStorefrontTheme(r.storefront, str(b?.palette, DEFAULT_BUSINESS_PALETTE)),
      social: parsePublicSocial(r.storefront),
      languages: resolveStorefrontLanguages(obj(r.storefront).languages),
    },
  };
}

// ─────────────────────────────── Receipt ───────────────────────────────

export interface TrackedReceiptLine {
  readonly name: string;
  /** The menu's Hindi / Marathi names (the bill's local line). */
  readonly translations?: MenuNameTranslations;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly totalPrice: number;
  /** Option names (size, spice, add-ons) and removals, as chosen. */
  readonly options: readonly string[];
  readonly removals: readonly string[];
}

export interface TrackedReceiptPayment {
  readonly method: string;
  readonly amount: number;
  readonly refundedAmount: number;
  readonly tipAmount: number;
  readonly paidAt: string;
}

/**
 * `GET public/order/track/:token/receipt` (CX4): the printable receipt /
 * tax invoice. Every amount is the server's stored figure; nothing here is
 * summed into a total.
 */
export interface TrackedReceipt {
  readonly business: {
    readonly name: string;
    readonly slug: string;
    readonly logo: string | null;
    readonly legalName: string | null;
    readonly gstin: string | null;
    /** CQ-16: a food business's FSSAI number (on every food bill); null otherwise. */
    readonly fssai: string | null;
    readonly address: string | null;
    readonly phone: string | null;
    readonly palette: string;
    readonly timezone: string;
  };
  readonly order: {
    readonly orderNumber: string;
    readonly callNumber: string;
    readonly orderType: string;
    readonly status: string;
    readonly paymentStatus: string;
    readonly tableNumber: string | null;
    readonly currency: string;
    readonly createdAt: string;
    /** The tax invoice once issued, else null (a bill). */
    readonly invoice: {
      readonly number: string;
      readonly invoicedAt: string;
      readonly suppliedAt: string | null;
    } | null;
    readonly taxRegime: string;
  };
  readonly lines: readonly TrackedReceiptLine[];
  readonly pricing: {
    readonly subtotal: number;
    readonly discountAmount: number;
    readonly pointsDiscount: number;
    readonly couponCode: string | null;
    readonly serviceCharge: number;
    readonly deliveryFee: number;
    readonly taxAmount: number;
    readonly taxLines: readonly { readonly name: string; readonly amount: number }[];
    readonly taxNote: string | null;
    /** TAX-2: the GST inside the prices; null when prices exclude it. */
    readonly taxInclusive: {
      readonly taxableValue: number;
      readonly taxIncluded: number;
      readonly taxAdded: number;
    } | null;
    readonly total: number;
  };
  readonly payments: readonly TrackedReceiptPayment[];
  readonly totals: {
    readonly paid: number;
    readonly refunded: number;
    readonly netPaid: number;
    readonly tips: number;
    readonly balanceDue: number;
  };
  readonly refund: TrackedRefund | null;
  readonly storefront: Pick<PublicStorefront, 'theme' | 'languages'>;
}

/** The seller block of a tracked receipt (CQ-16: with the FSSAI number). */
function trackedBusinessOf(b: Record<string, unknown>): TrackedReceipt['business'] {
  return {
    name: str(b.name),
    slug: str(b.slug),
    logo: strOrNull(b.logo),
    legalName: strOrNull(b.legalName),
    gstin: strOrNull(b.gstin),
    fssai: strOrNull(b.fssai),
    address: strOrNull(b.address),
    phone: strOrNull(b.phone),
    palette: str(b.palette, DEFAULT_BUSINESS_PALETTE),
    timezone: str(b.timezone) || 'Asia/Kolkata',
  };
}

export function parseTrackedReceipt(raw: unknown): TrackedReceipt {
  const r = obj(raw);
  const b = obj(r.business);
  const o = obj(r.order);
  const p = obj(r.pricing);
  const t = obj(r.totals);
  const inv = o.invoice ? obj(o.invoice) : null;
  const strings = (v: unknown) => arr(v).filter((x): x is string => typeof x === 'string' && !!x);
  const business = trackedBusinessOf(b);
  const palette = business.palette;
  return {
    business,
    order: {
      orderNumber: str(o.orderNumber),
      callNumber: str(o.callNumber) || str(o.orderNumber).slice(-4),
      orderType: str(o.orderType),
      status: str(o.status),
      paymentStatus: str(o.paymentStatus, 'pending'),
      tableNumber: strOrNull(o.tableNumber),
      currency: str(o.currency, 'INR'),
      createdAt: str(o.createdAt),
      invoice:
        inv && str(inv.number) && str(inv.invoicedAt)
          ? { number: str(inv.number), invoicedAt: str(inv.invoicedAt), suppliedAt: strOrNull(inv.suppliedAt) }
          : null,
      taxRegime: str(o.taxRegime, 'regular'),
    },
    lines: arr(r.lines).map((l) => {
      const x = obj(l);
      const translations = menuNameTranslations(x.translations);
      return {
        name: str(x.name),
        ...(translations && { translations }),
        quantity: num(x.quantity, 1),
        unitPrice: num(x.unitPrice),
        totalPrice: num(x.totalPrice),
        options: strings(x.modifiers),
        removals: strings(x.removals),
      };
    }),
    pricing: {
      subtotal: num(p.subtotal),
      discountAmount: num(p.discountAmount),
      pointsDiscount: num(p.pointsDiscount),
      couponCode: strOrNull(p.couponCode),
      serviceCharge: num(p.serviceCharge),
      deliveryFee: num(p.deliveryFee),
      taxAmount: num(p.taxAmount),
      taxLines: arr(p.taxLines)
        .map((x) => ({ name: str(obj(x).name), amount: num(obj(x).amount) }))
        .filter((x) => x.name),
      taxNote: strOrNull(p.taxNote),
      taxInclusive: p.taxInclusive
        ? {
            taxableValue: num(obj(p.taxInclusive).taxableValue),
            taxIncluded: num(obj(p.taxInclusive).taxIncluded),
            taxAdded: num(obj(p.taxInclusive).taxAdded),
          }
        : null,
      total: num(p.total),
    },
    payments: arr(r.payments).map((x) => {
      const y = obj(x);
      return {
        method: str(y.method),
        amount: num(y.amount),
        refundedAmount: num(y.refundedAmount),
        tipAmount: num(y.tipAmount),
        paidAt: str(y.paidAt),
      };
    }),
    totals: {
      paid: num(t.paid),
      refunded: num(t.refunded),
      netPaid: num(t.netPaid),
      tips: num(t.tips),
      balanceDue: num(t.balanceDue),
    },
    refund: parseRefund(r.refund),
    storefront: {
      theme: parsePublicStorefrontTheme(r.storefront, palette),
      languages: resolveStorefrontLanguages(obj(r.storefront).languages),
    },
  };
}

// ─────────────────────────────── Account ───────────────────────────────

export interface CustomerProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly image: string | null;
  /** Last 4 digits only (ONL-FR-52). */
  readonly phoneLast4: string | null;
  readonly deletionRequestedAt: string | null;
  /**
   * Compliance PR-5: the notice and the 18+ declaration are still to accept;
   * signed-in checkout and loyalty answer 403 AGE_CONFIRMATION_REQUIRED
   * until they are.
   */
  readonly noticeRequired: boolean;
}

export function parseCustomerProfile(raw: unknown): CustomerProfile {
  const r = obj(raw);
  const phone = strOrNull(r.phoneNumber);
  return {
    id: str(r.id),
    name: str(r.name),
    email: strOrNull(r.email),
    image: strOrNull(r.image),
    phoneLast4: phone ? phone.replace(/\D/g, '').slice(-4) : null,
    deletionRequestedAt: strOrNull(r.deletionRequestedAt),
    // Older API without the field: don't ask (the server still enforces).
    noticeRequired: r.noticeRequired === true,
  };
}

/** `GET /public/business/:slug/privacy`: the hosted guest notice (PR-5). */
export interface GuestPrivacy {
  readonly business: { readonly name: string; readonly slug: string; readonly locality: string | null };
  readonly contact: { readonly email: string | null; readonly phone: string | null };
  readonly noticeUrl: string | null;
  readonly uses: readonly string[];
  readonly noticeVersion: string;
  /** The restaurant's guest page theme (GC1) and guest languages (i18n PR 4). */
  readonly storefront: { readonly theme: PublicStorefrontTheme; readonly languages: StorefrontLanguages };
}

export function parseGuestPrivacy(raw: unknown): GuestPrivacy {
  const r = obj(raw);
  const b = obj(r.business);
  const c = obj(r.contact);
  const url = strOrNull(r.noticeUrl);
  return {
    business: { name: str(b.name), slug: str(b.slug), locality: strOrNull(b.locality) },
    contact: { email: strOrNull(c.email), phone: strOrNull(c.phone) },
    noticeUrl: url && /^https:\/\//i.test(url) ? url : null,
    uses: arr(r.uses).filter((u): u is string => typeof u === 'string'),
    noticeVersion: str(r.noticeVersion),
    storefront: {
      theme: parsePublicStorefrontTheme(r.storefront, DEFAULT_BUSINESS_PALETTE),
      languages: resolveStorefrontLanguages(obj(r.storefront).languages),
    },
  };
}

export interface CustomerAddress {
  readonly id: string;
  readonly label: string | null;
  readonly line1: string;
  readonly line2: string | null;
  readonly landmark: string | null;
  readonly city: string;
  readonly state: string | null;
  readonly pincode: string;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly isDefault: boolean;
}

export function parseAddresses(raw: unknown): CustomerAddress[] {
  const list = Array.isArray(raw) ? raw : arr(obj(raw).addresses);
  return list.map((a) => {
    const r = obj(a);
    return {
      id: str(r.id),
      label: strOrNull(r.label),
      line1: str(r.line1),
      line2: strOrNull(r.line2),
      landmark: strOrNull(r.landmark),
      city: str(r.city),
      state: strOrNull(r.state),
      pincode: str(r.pincode),
      lat: numOrNull(r.latitude),
      lng: numOrNull(r.longitude),
      isDefault: bool(r.isDefault),
    };
  });
}

/** One line of text for an address. */
export function addressText(
  a: Pick<CustomerAddress, 'line1' | 'line2' | 'landmark' | 'city' | 'pincode'>,
): string {
  return [a.line1, a.line2, a.landmark, a.city, a.pincode].filter(Boolean).join(', ');
}

export interface AccountOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly status: string;
  readonly paymentStatus: string;
  readonly currency: string;
  readonly createdAt: string;
  readonly total: number;
  readonly pricing: QuotePricing;
  readonly lines: readonly TrackedLine[];
  readonly trackingToken: string | null;
  readonly orderType: string;
  /** "Ready by" when the business gave one (ISO), else null (CX3). */
  readonly estimatedReadyAt: string | null;
  readonly restaurant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly logo: string | null;
  } | null;
}

export function parseAccountOrders(raw: unknown): {
  orders: AccountOrder[];
  nextCursor: string | null;
} {
  const r = obj(raw);
  return {
    orders: arr(r.orders).map((x) => {
      const o = obj(x);
      // FND-2: the wire name is `business`; `restaurant` is the deprecated
      // alias older servers send (the parsed field keeps its old name).
      const ref = o.business ?? o.restaurant;
      const rest = ref ? obj(ref) : null;
      const pricing = parseStorePricing(o.pricing);
      return {
        id: str(o.id),
        orderNumber: str(o.orderNumber),
        dailyNumber: typeof o.dailyNumber === 'number' ? o.dailyNumber : null,
        status: str(o.status),
        paymentStatus: str(o.paymentStatus),
        currency: str(o.currency, 'INR'),
        createdAt: str(o.createdAt),
        total: pricing.total,
        pricing,
        lines: arr(o.items).map((i) => {
          const it = obj(i);
          return {
            name: str(it.name),
            quantity: num(it.quantity, 1),
            totalPrice: num(it.totalPrice),
            options: optionsSummary(it.modifiers),
            cancelled: it.status === 'cancelled',
          };
        }),
        trackingToken: strOrNull(o.trackingToken),
        orderType: str(o.orderType),
        estimatedReadyAt: strOrNull(o.estimatedReadyAt),
        restaurant: rest
          ? {
              id: str(rest.id),
              name: str(rest.name),
              slug: str(rest.slug),
              logo: strOrNull(rest.logo),
            }
          : null,
      };
    }),
    nextCursor: strOrNull(r.nextCursor),
  };
}

/** A business the signed-in guest ordered from (CX3, `me/places`). */
export interface CustomerPlace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  readonly lastOrderAt: string;
  readonly orderCount: number;
}

export function parseCustomerPlaces(raw: unknown): CustomerPlace[] {
  return arr(obj(raw).places)
    .map((x) => {
      const p = obj(x);
      return {
        id: str(p.id),
        name: str(p.name),
        slug: str(p.slug),
        logo: strOrNull(p.logo),
        lastOrderAt: str(p.lastOrderAt),
        orderCount: num(p.orderCount),
      };
    })
    .filter((p) => p.slug && p.name);
}

/** A ledger move as the guest reads it (CX13). */
export type GuestLoyaltyKind =
  | 'earned'
  | 'bonus'
  | 'used'
  | 'returned'
  | 'reversed'
  | 'expired'
  | 'adjusted'
  | 'moved';

const GUEST_LOYALTY_KINDS: readonly GuestLoyaltyKind[] = [
  'earned',
  'bonus',
  'used',
  'returned',
  'reversed',
  'expired',
  'adjusted',
  'moved',
];

export interface GuestLoyaltyMove {
  readonly id: string;
  readonly at: string;
  readonly kind: GuestLoyaltyKind;
  /** Signed points. */
  readonly points: number;
  readonly orderNumber: string | null;
}

/**
 * The guest's points at one business (`GET customer-auth/me/loyalty`, CX13):
 * every figure is the server's (balance, its value, tier progress, what can
 * be used), never worked out here.
 */
export interface LoyaltyBalance {
  readonly businessId: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  readonly currency: string;
  /** The programme is running (paused: the balance stays, nothing to use). */
  readonly active: boolean;
  /** The owner shows points on the guest pages. */
  readonly showOnGuestPages: boolean;
  readonly points: number;
  readonly pointsValue: number;
  readonly lifetimePoints: number;
  readonly tier: { readonly name: string; readonly minPoints: number; readonly multiplier: number } | null;
  readonly nextTier: { readonly name: string; readonly minPoints: number; readonly pointsToGo: number } | null;
  /** 0–1 toward the next tier; null at the top. */
  readonly progress: number | null;
  readonly expiring: { readonly points: number; readonly on: string } | null;
  readonly earn: { readonly pointsPerUnit: number; readonly multiplier: number };
  readonly redeem: {
    readonly enabled: boolean;
    readonly rate: number;
    readonly minimumPoints: number;
    readonly maxPctOfBill: number;
    readonly oncePerDay: boolean;
    readonly canRedeemNow: boolean;
    readonly pointsToMinimum: number;
  };
  readonly recent: readonly GuestLoyaltyMove[];
}

function parseLoyaltyRow(x: unknown): LoyaltyBalance | null {
  const r = obj(x);
  const slug = str(r.slug) || str(r.restaurantSlug);
  const name = str(r.name) || str(r.restaurantName);
  if (!slug || !name) return null;
  const tier = r.tier && typeof r.tier === 'object' ? obj(r.tier) : null;
  const next = r.nextTier && typeof r.nextTier === 'object' ? obj(r.nextTier) : null;
  const exp = r.expiring && typeof r.expiring === 'object' ? obj(r.expiring) : null;
  const earn = obj(r.earn);
  const redeem = obj(r.redeem);
  const progress = numOrNull(r.progress);
  return {
    businessId: str(r.businessId),
    name,
    slug,
    logo: strOrNull(r.logo),
    currency: str(r.currency, 'INR') || 'INR',
    active: bool(r.active),
    showOnGuestPages: bool(r.showOnGuestPages),
    points: num(r.points),
    pointsValue: num(r.pointsValue),
    lifetimePoints: num(r.lifetimePoints),
    tier: tier
      ? { name: str(tier.name), minPoints: num(tier.minPoints), multiplier: num(tier.multiplier, 1) || 1 }
      : typeof r.tierName === 'string' && r.tierName
        ? { name: r.tierName, minPoints: 0, multiplier: 1 }
        : null,
    nextTier: next
      ? { name: str(next.name), minPoints: num(next.minPoints), pointsToGo: num(next.pointsToGo) }
      : null,
    progress: progress === null ? null : Math.min(1, Math.max(0, progress)),
    expiring: exp && str(exp.on) ? { points: num(exp.points), on: str(exp.on) } : null,
    earn: { pointsPerUnit: num(earn.pointsPerUnit), multiplier: num(earn.multiplier, 1) || 1 },
    redeem: {
      enabled: bool(redeem.enabled),
      rate: num(redeem.rate),
      minimumPoints: num(redeem.minimumPoints),
      maxPctOfBill: num(redeem.maxPctOfBill),
      oncePerDay: bool(redeem.oncePerDay),
      canRedeemNow: bool(redeem.canRedeemNow),
      pointsToMinimum: num(redeem.pointsToMinimum),
    },
    recent: arr(r.recent)
      .map((m): GuestLoyaltyMove | null => {
        const v = obj(m);
        const kind = str(v.kind) as GuestLoyaltyKind;
        if (!str(v.id) || !str(v.at)) return null;
        return {
          id: str(v.id),
          at: str(v.at),
          kind: GUEST_LOYALTY_KINDS.includes(kind) ? kind : 'adjusted',
          points: num(v.points),
          orderNumber: strOrNull(v.orderNumber),
        };
      })
      .filter((m): m is GuestLoyaltyMove => m !== null),
  };
}

/** `{ loyalty: [...] }` (or a bare list) → the guest's accounts. */
export function parseLoyalty(raw: unknown): LoyaltyBalance[] {
  const list = Array.isArray(raw) ? raw : arr(obj(raw).loyalty);
  return list.map(parseLoyaltyRow).filter((r): r is LoyaltyBalance => r !== null);
}

/**
 * QA-6: a business the account ordered from where its orders collect no
 * points (no verified phone there yet); verifying a phone starts them.
 */
export interface LoyaltyNotCollecting {
  readonly businessId: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
}

export interface LoyaltyView {
  readonly balances: LoyaltyBalance[];
  readonly notCollecting: LoyaltyNotCollecting[];
}

export function parseLoyaltyView(raw: unknown): LoyaltyView {
  const notCollecting = arr(obj(raw).notCollecting).flatMap((x) => {
    const r = obj(x);
    const slug = str(r.slug);
    if (!slug) return [];
    return [{ businessId: str(r.businessId), name: str(r.name), slug, logo: strOrNull(r.logo) }];
  });
  return { balances: parseLoyalty(raw), notCollecting };
}

export interface CustomerSession {
  readonly id: string;
  readonly userAgent: string | null;
  readonly updatedAt: string;
  readonly current: boolean;
}

export function parseCustomerSessions(raw: unknown): CustomerSession[] {
  const list = Array.isArray(raw) ? raw : arr(obj(raw).sessions);
  return list.map((x) => {
    const r = obj(x);
    return {
      id: str(r.id),
      userAgent: strOrNull(r.userAgent),
      updatedAt: str(r.updatedAt),
      current: bool(r.current),
    };
  });
}
