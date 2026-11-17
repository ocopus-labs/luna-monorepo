import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import {
  TIER_LABELS,
  getBusinessTypeConfig,
  getFeatureBySlug,
  getFeatureLabel,
  type BusinessType,
} from '@ocopus/domain/browser';

/**
 * Words for the feature registry, business types and plan tiers as Settings
 * shows them (i18n PR 5). Like `$lib/i18n/labels.ts`, English keeps the
 * domain's own words (per-business-type feature labels included) and other
 * languages look the id up here, falling back to the domain's English for
 * anything unmapped. Static maps, never `m[key]`.
 */

type Message = () => string;

/** Per feature: the default words, plus a business type's own name where the domain has one. */
const FEATURES: Readonly<Record<string, { default: Message } & Partial<Record<string, Message>>>> =
  {
    pos: { default: () => 'POS' },
    orders: {
      default: m.settings_feature_orders,
      salon: m.settings_feature_appointments,
      spa: m.settings_feature_appointments,
      clinic: m.settings_feature_appointments,
      gym: m.settings_feature_memberships,
    },
    customers: {
      default: m.settings_feature_customers,
      gym: m.settings_feature_members,
      clinic: m.settings_feature_patients,
    },
    tables: { default: m.settings_feature_tables, cafe: m.settings_feature_seating },
    menu: {
      default: m.settings_feature_menu,
      retail: m.settings_feature_catalog,
      gym: m.settings_feature_products,
    },
    reservations: { default: m.settings_feature_reservations },
    'qr-ordering': { default: m.settings_feature_qr_ordering },
    inventory: { default: m.settings_feature_inventory },
    'simple-stock': {
      default: m.settings_feature_simple_stock,
      retail: m.settings_feature_stock_levels,
    },
    expenses: { default: m.settings_feature_expenses },
    loyalty: { default: m.settings_feature_loyalty },
    'loyalty-lite': { default: m.settings_feature_loyalty_lite },
    coupons: { default: m.settings_feature_coupons },
    campaigns: { default: m.settings_feature_campaigns },
    team: { default: m.settings_feature_team },
    analytics: { default: m.settings_feature_analytics },
    'full-analytics': { default: m.settings_feature_full_analytics },
    'daily-summary': { default: m.settings_feature_daily_summary },
    'daily-summary-email': { default: m.settings_feature_daily_summary_email },
    scheduling: { default: m.settings_feature_scheduling },
    kds: { default: m.settings_feature_kds },
    'ai-assistant': { default: m.settings_feature_ai_assistant },
    api: { default: m.settings_feature_api },
    'white-label': { default: m.settings_feature_white_label },
    'online-ordering': { default: m.settings_feature_online_ordering },
    'online-bookings': { default: m.settings_feature_online_bookings },
    reviews: { default: m.settings_feature_reviews },
    'guest-page-themes': { default: m.settings_feature_guest_page_themes },
    attendance: { default: m.settings_feature_attendance },
    'lan-hub': { default: m.settings_feature_lan_hub },
    'accounting-integrations': { default: m.settings_feature_accounting_integrations },
    'inventory-automation': { default: m.settings_feature_inventory_automation },
    'priority-support': { default: m.settings_feature_priority_support },
    franchise: { default: m.settings_feature_franchise },
    company: {
      default: m.settings_feature_company,
      retail: m.settings_feature_company_retail,
    },
    'day-close': { default: m.settings_feature_day_close },
    'custom-domain': { default: m.settings_feature_custom_domain },
    'accounting-ledgers': { default: m.settings_feature_books },
  };

const DESCRIPTIONS: Readonly<Record<string, Message>> = {
  pos: m.settings_feature_desc_pos,
  orders: m.settings_feature_desc_orders,
  customers: m.settings_feature_desc_customers,
  tables: m.settings_feature_desc_tables,
  menu: m.settings_feature_desc_menu,
  reservations: m.settings_feature_desc_reservations,
  'qr-ordering': m.settings_feature_desc_qr_ordering,
  inventory: m.settings_feature_desc_inventory,
  expenses: m.settings_feature_desc_expenses,
  loyalty: m.settings_feature_desc_loyalty,
  coupons: m.settings_feature_desc_coupons,
  campaigns: m.settings_feature_desc_campaigns,
  team: m.settings_feature_desc_team,
  analytics: m.settings_feature_desc_analytics,
  'full-analytics': m.settings_feature_desc_full_analytics,
  'daily-summary': m.settings_feature_desc_daily_summary,
  'accounting-ledgers': m.settings_feature_desc_books,
  'daily-summary-email': m.settings_feature_desc_daily_summary_email,
  scheduling: m.settings_feature_desc_scheduling,
  kds: m.settings_feature_desc_kds,
  'ai-assistant': m.settings_feature_desc_ai_assistant,
  api: m.settings_feature_desc_api,
  'white-label': m.settings_feature_desc_white_label,
  'online-ordering': m.settings_feature_desc_online_ordering,
  'online-bookings': m.settings_feature_desc_online_bookings,
  reviews: m.settings_feature_desc_reviews,
  'guest-page-themes': m.settings_feature_desc_guest_page_themes,
  attendance: m.settings_feature_desc_attendance,
  'lan-hub': m.settings_feature_desc_lan_hub,
  'accounting-integrations': m.settings_feature_desc_accounting_integrations,
  'inventory-automation': m.settings_feature_desc_inventory_automation,
  'priority-support': m.settings_feature_desc_priority_support,
  franchise: m.settings_feature_desc_franchise,
  company: m.settings_feature_desc_company,
  'simple-stock': m.settings_feature_desc_simple_stock,
  'loyalty-lite': m.settings_feature_desc_loyalty_lite,
  'day-close': m.settings_feature_desc_day_close,
  'custom-domain': m.settings_feature_desc_custom_domain,
};

const TYPES: Readonly<Record<string, Message>> = {
  restaurant: m.settings_type_restaurant,
  cafe: m.settings_type_cafe,
  bar: m.settings_type_bar,
  food_truck: m.settings_type_food_truck,
  salon: m.settings_type_salon,
  spa: m.settings_type_spa,
  gym: m.settings_type_gym,
  retail: m.settings_type_retail,
  clinic: m.settings_type_clinic,
  other: m.settings_type_other,
};

const TIERS: Readonly<Record<string, Message>> = {
  FREE: m.settings_tier_free,
  STARTER: m.settings_tier_starter,
  GROWTH: m.settings_tier_growth,
  PRO: m.settings_tier_pro,
  ENTERPRISE: m.settings_tier_enterprise,
};

function pick(english: string, translated: Message | undefined): string {
  return getLocale() === 'en' || !translated ? english : translated();
}

/** "Orders" / "Appointments" (salon) / "ऑर्डर"; the domain's `getFeatureLabel` in English. */
export function featureLabel(slug: string, businessType: string): string {
  const words = FEATURES[slug];
  return pick(getFeatureLabel(slug, businessType), words?.[businessType] ?? words?.default);
}

/** A feature's one-line description; `english` is the server's or the registry's copy. */
export function featureDescription(slug: string, english?: string): string {
  return pick(english ?? getFeatureBySlug(slug)?.description ?? '', DESCRIPTIONS[slug]);
}

/** "Restaurant", "Bar / Pub", … (unknown types read as words, never snake_case). */
export function businessTypeLabel(type: string): string {
  const english = getBusinessTypeConfig(type as BusinessType)?.label ?? type.replace(/_/g, ' ');
  return pick(english, TYPES[type]);
}

/** "Starter", "Growth", … as the domain names the plan tiers. */
export function tierLabel(tier: string): string {
  return pick((TIER_LABELS as Readonly<Record<string, string>>)[tier] ?? tier, TIERS[tier]);
}

/** Labels joined the way Settings lists them ("Coupons, Reservations, Expenses"). */
export function featureList(slugs: readonly string[], businessType: string): string {
  return slugs.map((s) => featureLabel(s, businessType)).join(', ');
}
