/**
 * Product events (PostHog plan §1.5): the closed catalog of what the apps,
 * the guest pages, the marketing site and the API may send to product
 * analytics. Named "product events" so they don't read as the sales
 * `analytics` screens.
 *
 * Every property is an enum, a boolean, a count or a count bucket: no free
 * text, no ids, no URLs, no names or contact details, no money. A client
 * sends only what is declared here (`productEventProps` drops the rest), and
 * `test/product-events.test.ts` refuses a property key that looks personal.
 *
 * Server events carry no person: they are service usage statistics about a
 * business, sent with the business as the only identity.
 *
 * Nothing here sends anything; the clients and the API module do, and only
 * with consent where the privacy notice says so.
 */
import { BUSINESS_TYPES } from './business-types';
import { PLAN_SLUG_TIERS } from './feature-registry';
import { OPTIONAL_STAFF_CONSENTS } from './legal';
import { ORDER_SOURCES, ORDER_TYPES } from './orders';
import { ONBOARDING_STEP_IDS } from './onboarding';
import { ORDER_PAYMENT_METHODS } from './payments';
import { DEVICE_KINDS } from './devices';

/** Where an event may come from. */
export const PRODUCT_EVENT_SOURCES = ['staff', 'guest', 'marketing', 'server'] as const;
export type ProductEventSource = (typeof PRODUCT_EVENT_SOURCES)[number];

/** Count buckets: a batch size is reported as one of these, never exactly. */
export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-100', 'over_100'] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

/** The bucket a count falls in (a negative or non-finite count is `0`). */
export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n === 1) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return 'over_100';
}

export type ProductEventProp =
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'boolean' }
  /** A whole number from 0 to {@link PRODUCT_EVENT_COUNT_MAX}. */
  | { readonly kind: 'count' }
  /** One of {@link COUNT_BUCKETS}. */
  | { readonly kind: 'bucket' };

export interface ProductEventSpec {
  readonly source: ProductEventSource;
  readonly props: Readonly<Record<string, ProductEventProp>>;
}

/** The largest `count` property a client may send. */
export const PRODUCT_EVENT_COUNT_MAX = 10_000;

const oneOf = <const V extends readonly string[]>(values: V) => ({ kind: 'enum', values }) as const;
const flag = { kind: 'boolean' } as const;
const bucket = { kind: 'bucket' } as const;

/** Where a guest is ordering from. */
export const GUEST_SURFACES = ['qr', 'online'] as const;

/** How far an order had gone when it was voided. */
export const VOID_STAGES = ['draft', 'sent', 'paid'] as const;

/** The settings areas a `settings_saved` event names. */
export const SETTINGS_AREAS = [
  'general',
  'billing',
  'taxes',
  'printing',
  'devices',
  'offline',
  'payments',
  'guest_pages',
  'online_ordering',
  'kitchen',
  'tables',
  'notifications',
  'team',
  'privacy',
  'other',
] as const;

/** Marketing CTA placements (the same list as the site's `PLACEMENTS`). */
export const MARKETING_PLACEMENTS = [
  'header',
  'hero',
  'beat_pos',
  'beat_kds',
  'beat_tables',
  'beat_qr',
  'beat_close',
  'price_band',
  'pricing_free',
  'pricing_pro',
  'pricing_final',
  'final',
  '404',
  'contact',
  'feature',
  'use_case',
  'guide',
  'compare',
  'faq',
  'glossary',
] as const;

/** Where the marketing site's sign-in link sits. */
export const MARKETING_SIGNIN_PLACEMENTS = ['header', 'menu'] as const;

/** The marketing site's FAQ ids (`content/faq.ts`). */
export const MARKETING_FAQ_IDS = [
  'after-trial',
  'change-plan',
  'cut',
  'data',
  'failed-payment',
  'gst',
  'gst-invoice',
  'hardware',
  'internet',
  'outlets',
  'price',
  'staff',
  'switching',
  'trial',
  'upi',
  'whatsapp',
] as const;

/** Plan slugs, lowercase (`free`, `pro`, …). */
export const PLAN_SLUGS = Object.keys(PLAN_SLUG_TIERS) as readonly string[];

const BUSINESS_TYPE_VALUES = Object.values(BUSINESS_TYPES);

export const PRODUCT_EVENTS = {
  // ── Staff apps (web, PWA, Windows, Android), with the person's consent ──
  pos_order_submitted: { source: 'staff', props: { order_type: oneOf(ORDER_TYPES), offline: flag } },
  pos_payment_completed: { source: 'staff', props: { method: oneOf(ORDER_PAYMENT_METHODS) } },
  pos_order_voided: { source: 'staff', props: { stage: oneOf(VOID_STAGES) } },
  kds_ticket_bumped: { source: 'staff', props: {} },
  onboarding_step_completed: { source: 'staff', props: { step: oneOf(ONBOARDING_STEP_IDS) } },
  menu_item_created: { source: 'staff', props: {} },
  settings_saved: { source: 'staff', props: { area: oneOf(SETTINGS_AREAS) } },
  offline_mode_entered: { source: 'staff', props: {} },
  outbox_synced: { source: 'staff', props: { count: bucket } },
  consent_changed: { source: 'staff', props: { type: oneOf(OPTIONAL_STAFF_CONSENTS), granted: flag } },

  // ── Guest pages (QR and online ordering), never identified ──
  guest_menu_viewed: { source: 'guest', props: { surface: oneOf(GUEST_SURFACES) } },
  guest_item_added: { source: 'guest', props: {} },
  guest_checkout_started: { source: 'guest', props: { surface: oneOf(GUEST_SURFACES) } },
  guest_order_placed: { source: 'guest', props: { surface: oneOf(GUEST_SURFACES), prepaid: flag } },
  guest_staff_called: { source: 'guest', props: {} },

  // ── Marketing site (the shapes it sent to Plausible) ──
  cta_click: { source: 'marketing', props: { placement: oneOf(MARKETING_PLACEMENTS), plan: oneOf(PLAN_SLUGS) } },
  signin_click: { source: 'marketing', props: { placement: oneOf(MARKETING_SIGNIN_PLACEMENTS) } },
  mailto_click: { source: 'marketing', props: { kind: oneOf(['support', 'sales'] as const) } },
  faq_open: { source: 'marketing', props: { id: oneOf(MARKETING_FAQ_IDS) } },

  // ── API: about a business, no person ──
  business_created: { source: 'server', props: { business_type: oneOf(BUSINESS_TYPE_VALUES) } },
  order_created: {
    source: 'server',
    props: { channel: oneOf(ORDER_SOURCES), order_type: oneOf(ORDER_TYPES), offline: flag },
  },
  subscription_changed: {
    source: 'server',
    props: { plan_tier: oneOf(PLAN_SLUGS), change: oneOf(['started', 'upgraded', 'downgraded', 'cancelled'] as const) },
  },
  device_paired: { source: 'server', props: { kind: oneOf(DEVICE_KINDS) } },
  offline_batch_synced: { source: 'server', props: { count: bucket } },
} as const satisfies Readonly<Record<string, ProductEventSpec>>;

export type ProductEventName = keyof typeof PRODUCT_EVENTS;

type PropValue<P> = P extends { kind: 'enum'; values: readonly (infer V)[] }
  ? V
  : P extends { kind: 'boolean' }
    ? boolean
    : P extends { kind: 'bucket' }
      ? CountBucket
      : P extends { kind: 'count' }
        ? number
        : never;

/** The properties an event takes, typed from the catalog. */
export type ProductEventProps<E extends ProductEventName> = {
  -readonly [K in keyof (typeof PRODUCT_EVENTS)[E]['props']]: PropValue<(typeof PRODUCT_EVENTS)[E]['props'][K]>;
};

/** The events one source may send. */
export type ProductEventFrom<S extends ProductEventSource> = {
  [E in ProductEventName]: (typeof PRODUCT_EVENTS)[E]['source'] extends S ? E : never;
}[ProductEventName];

export function isProductEvent(name: string): name is ProductEventName {
  return Object.prototype.hasOwnProperty.call(PRODUCT_EVENTS, name);
}

/**
 * The declared properties of `props` for event `name`, each checked against
 * its spec; anything undeclared or out of range is dropped. Null when the
 * event isn't in the catalog. What a client actually sends goes through this.
 */
export function productEventProps(name: string, props: unknown): Record<string, string | number | boolean> | null {
  if (!isProductEvent(name)) return null;
  const spec: Readonly<Record<string, ProductEventProp>> = PRODUCT_EVENTS[name].props;
  const input = props && typeof props === 'object' ? (props as Record<string, unknown>) : {};
  const out: Record<string, string | number | boolean> = {};
  for (const [key, prop] of Object.entries(spec)) {
    const v = input[key];
    if (prop.kind === 'enum') {
      if (typeof v === 'string' && prop.values.includes(v)) out[key] = v;
    } else if (prop.kind === 'boolean') {
      if (typeof v === 'boolean') out[key] = v;
    } else if (prop.kind === 'bucket') {
      if (typeof v === 'string' && (COUNT_BUCKETS as readonly string[]).includes(v)) out[key] = v;
    } else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= PRODUCT_EVENT_COUNT_MAX) {
      out[key] = v;
    }
  }
  return out;
}
