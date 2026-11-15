import type { CapabilityReason, Vertical } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { IconName } from '@ocopus/ui';

/**
 * What the caller may do in Settings (PRD 16 §2, settings-brief §2), from the
 * generated capability map on the server (`$lib/access/settings-access`), as
 * plain flags so the manifest never reaches the browser.
 */

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'hours'
  | 'notifications'
  | 'payment-methods'
  | 'credentials'
  | 'payments'
  | 'tax'
  | 'online-ordering'
  | 'delivery'
  | 'online-bookings'
  | 'guest-pages'
  | 'online-apps'
  | 'kitchen-stations'
  | 'printers'
  | 'order-board'
  | 'price-tags'
  | 'loyalty'
  | 'promotions'
  | 'inventory'
  | 'devices'
  | 'offline'
  | 'features'
  | 'api-keys'
  | 'assistant-usage'
  | 'privacy-requests'
  | 'import'
  | 'brand'
  | 'billing';

export interface SectionAccess {
  readonly read: boolean;
  /** Why read is denied (for the state notice); null when readable. */
  readonly reason: CapabilityReason | null;
  readonly write: boolean;
}

export interface SettingsAccess {
  readonly role: string;
  readonly isOwner: boolean;
  /** Our GST invoices: owners and the accountant (read-only, BE-INV-09). */
  readonly billingInvoices: boolean;
  /** Saving the billing details (owners, active business). */
  readonly billingDetailsWrite: boolean;
  readonly sections: Readonly<Record<SettingsSectionId, SectionAccess>>;
  /** General: identity + logo are owners only; defaults are MANAGER+. */
  readonly identityWrite: boolean;
  readonly logoWrite: boolean;
  readonly defaultsWrite: boolean;
  /** Payment gateways: managers may Verify but not save or delete. */
  readonly credentialsVerify: boolean;
  readonly credentialsDelete: boolean;
  /** QR ordering block inside UPI & QR (needs `qr-ordering`). */
  readonly qrOrdering: SectionAccess;
  /** Business type change (RO, FO, SA). */
  readonly typeChange: boolean;
  /** API keys: create/rotate need plan `api` (ENTERPRISE). */
  readonly apiKeysCreate: boolean;
  readonly apiKeysPlan: boolean;
  /** Kitchen stations & loyalty writes during feature grace. */
  readonly graceReadOnly: boolean;
  /** Readiness evaluator (MANAGER+). */
  readonly readiness: boolean;
  /** Tax settings readable (for rate in effect on other sections). */
  readonly taxRead: boolean;
  readonly enabledFeatures: readonly string[];
}

export interface RailItem {
  readonly id: SettingsSectionId;
  readonly label: string;
  /** Path under `/{type}/{slug}/settings`. */
  readonly path: string;
  readonly icon: IconName;
  readonly description: string;
}

export interface RailGroup {
  readonly id: 'business' | 'money' | 'operations' | 'platform';
  readonly label: string;
  readonly items: readonly RailItem[];
}

/** The one ordered rail (settings-brief §2). Filtered by `SettingsAccess`. */
export const SETTINGS_RAIL: readonly RailGroup[] = [
  {
    id: 'business',
    get label() {
      return m.settings_rail_group_business();
    },
    items: [
      {
        id: 'general',
        get label() {
          return m.settings_rail_general();
        },
        path: '',
        icon: 'store',
        get description() {
          return m.settings_rail_general_desc();
        },
      },
      {
        id: 'appearance',
        get label() {
          return m.settings_rail_appearance();
        },
        path: '/appearance',
        icon: 'theme',
        get description() {
          return m.settings_rail_appearance_desc();
        },
      },
      {
        id: 'hours',
        get label() {
          return m.settings_rail_hours();
        },
        path: '/hours',
        icon: 'time',
        get description() {
          return m.settings_rail_hours_desc();
        },
      },
      {
        id: 'notifications',
        get label() {
          return m.settings_rail_notifications();
        },
        path: '/notifications',
        icon: 'notifications',
        get description() {
          return m.settings_rail_notifications_desc();
        },
      },
      {
        id: 'privacy-requests',
        get label() {
          return m.settings_rail_privacy_requests();
        },
        path: '/privacy-requests',
        icon: 'privacy',
        get description() {
          return m.settings_rail_privacy_requests_desc();
        },
      },
      {
        id: 'import',
        get label() {
          return m.import_title();
        },
        path: '/import',
        icon: 'upload',
        get description() {
          return m.import_rail_desc();
        },
      },
      {
        id: 'brand',
        get label() {
          return m.settings_rail_brand();
        },
        path: '/brand',
        icon: 'businesses',
        get description() {
          return m.settings_rail_brand_desc();
        },
      },
    ],
  },
  {
    id: 'money',
    get label() {
      return m.settings_rail_group_money();
    },
    items: [
      {
        id: 'payment-methods',
        get label() {
          return m.settings_rail_payment_methods();
        },
        path: '/payment-methods',
        icon: 'cash',
        get description() {
          return m.settings_rail_payment_methods_desc();
        },
      },
      {
        id: 'credentials',
        get label() {
          return m.settings_rail_credentials();
        },
        path: '/payments/credentials',
        icon: 'card',
        get description() {
          return m.settings_rail_credentials_desc();
        },
      },
      {
        id: 'payments',
        get label() {
          return m.settings_rail_payments();
        },
        path: '/payments',
        icon: 'qr',
        get description() {
          return m.settings_rail_payments_desc();
        },
      },
      {
        id: 'tax',
        get label() {
          return m.settings_rail_tax();
        },
        path: '/tax',
        icon: 'percent',
        get description() {
          return m.settings_rail_tax_desc();
        },
      },
      {
        id: 'promotions',
        get label() {
          return m.settings_rail_promotions();
        },
        path: '/promotions',
        icon: 'tag',
        get description() {
          return m.settings_rail_promotions_desc();
        },
      },
    ],
  },
  {
    id: 'operations',
    get label() {
      return m.settings_rail_group_operations();
    },
    items: [
      {
        id: 'online-ordering',
        get label() {
          return m.settings_rail_online_ordering();
        },
        path: '/online-ordering',
        icon: 'takeaway',
        get description() {
          return m.settings_rail_online_ordering_desc();
        },
      },
      {
        id: 'delivery',
        get label() {
          return m.settings_rail_delivery();
        },
        path: '/delivery',
        icon: 'delivery',
        get description() {
          return m.settings_rail_delivery_desc();
        },
      },
      {
        id: 'online-bookings',
        get label() {
          return m.settings_rail_online_bookings();
        },
        path: '/online-bookings',
        icon: 'reservations',
        get description() {
          return m.settings_rail_online_bookings_desc();
        },
      },
      {
        id: 'guest-pages',
        get label() {
          return m.settings_guest_title();
        },
        path: '/guest-pages',
        icon: 'palette',
        get description() {
          return m.settings_rail_guest_pages_desc();
        },
      },
      {
        id: 'online-apps',
        get label() {
          return m.settings_rail_online_apps();
        },
        path: '/online-apps',
        icon: 'smartphone',
        get description() {
          return m.settings_rail_online_apps_desc();
        },
      },
      {
        id: 'kitchen-stations',
        get label() {
          return m.settings_rail_kitchen_stations();
        },
        path: '/kitchen-stations',
        icon: 'kitchen',
        get description() {
          return m.settings_rail_kitchen_stations_desc();
        },
      },
      {
        // CQ-22 (R-15): where printers are set up (on the device).
        id: 'printers',
        get label() {
          return m.settings_rail_printers();
        },
        path: '/printers',
        icon: 'printer',
        get description() {
          return m.settings_rail_printers_desc();
        },
      },
      {
        id: 'order-board',
        get label() {
          return m.settings_rail_order_board();
        },
        path: '/order-board',
        icon: 'order-board',
        get description() {
          return m.settings_rail_order_board_desc();
        },
      },
      {
        id: 'price-tags',
        get label() {
          return m.settings_rail_price_tags();
        },
        path: '/price-tags',
        icon: 'barcode',
        get description() {
          return m.settings_rail_price_tags_desc();
        },
      },
      {
        id: 'loyalty',
        get label() {
          return m.settings_rail_loyalty();
        },
        path: '/loyalty',
        icon: 'loyalty',
        get description() {
          return m.settings_rail_loyalty_desc();
        },
      },
      {
        id: 'inventory',
        get label() {
          return m.settings_rail_inventory();
        },
        path: '/inventory',
        icon: 'inventory',
        get description() {
          return m.settings_rail_inventory_desc();
        },
      },
      {
        id: 'devices',
        get label() {
          return m.settings_rail_devices();
        },
        path: '/devices',
        icon: 'device-tablet',
        get description() {
          return m.settings_rail_devices_desc();
        },
      },
      {
        id: 'offline',
        get label() {
          return m.settings_rail_offline();
        },
        path: '/offline',
        icon: 'wifi-off',
        get description() {
          return m.settings_rail_offline_desc();
        },
      },
    ],
  },
  {
    id: 'platform',
    get label() {
      return m.settings_rail_group_platform();
    },
    items: [
      {
        id: 'features',
        get label() {
          return m.settings_rail_features();
        },
        path: '/features',
        icon: 'layers',
        get description() {
          return m.settings_rail_features_desc();
        },
      },
      {
        id: 'assistant-usage',
        get label() {
          return m.settings_rail_assistant_usage();
        },
        path: '/assistant-usage',
        icon: 'assistant',
        get description() {
          return m.settings_rail_assistant_usage_desc();
        },
      },
      {
        id: 'api-keys',
        get label() {
          return m.settings_rail_api_keys();
        },
        path: '/api-keys',
        icon: 'key',
        get description() {
          return m.settings_rail_api_keys_desc();
        },
      },
      {
        id: 'billing',
        get label() {
          return m.settings_rail_billing();
        },
        path: '/billing',
        icon: 'billing',
        get description() {
          return m.settings_rail_billing_desc();
        },
      },
    ],
  },
];

export const RAIL_ITEMS: readonly RailItem[] = SETTINGS_RAIL.flatMap((g) => g.items);

/** The rail item a settings path belongs to (longest match). */
export function activeSection(pathname: string, base: string): RailItem | null {
  const path = pathname.replace(/\/+$/, '');
  let best: RailItem | null = null;
  for (const item of RAIL_ITEMS) {
    const href = `${base}${item.path}`;
    if (
      (path === href || path.startsWith(`${href}/`)) &&
      (!best || item.path.length > best.path.length)
    ) {
      best = item;
    }
  }
  return best;
}

/**
 * Sections that only mean something where food is collected at a counter:
 * the public order board ("Preparing" / "Ready" numbers). A shop or a salon
 * doesn't see it in the rail (hidden, not relabelled: archetypes.md §7);
 * access is unchanged, so a saved board keeps working.
 */
const FOOD_SERVICE_ONLY: ReadonlySet<SettingsSectionId> = new Set(['order-board']);

export function visibleRail(
  access: SettingsAccess,
  vertical: Vertical = 'restaurant',
): RailGroup[] {
  return SETTINGS_RAIL.map((g) => ({
    ...g,
    items: g.items
      .filter(
        (i) =>
          access.sections[i.id].read && (vertical === 'restaurant' || !FOOD_SERVICE_ONLY.has(i.id)),
      )
      .map((i) => (i.id === 'payments' ? { ...i, label: paymentsLabel(access) } : i)),
  })).filter((g) => g.items.length > 0);
}

/** "UPI and QR ordering" only where QR ordering exists; else just "UPI payments". */
export function paymentsLabel(access: SettingsAccess): string {
  return access.qrOrdering.read ? m.settings_rail_payments() : m.settings_u4_rail_upi();
}

/**
 * "Only owners can change this." from the write roles of a section. The
 * constants are tokens: `ReadOnlyNote` shows them in the UI language
 * (`readOnlyNoteText`), so pages keep passing `text={MANAGERS_PLUS}`.
 */
export const OWNERS_ONLY = 'Only owners can change this.';
export const MANAGERS_PLUS = 'Only owners and managers can change this.';
export const FEATURES_OWNERS = 'Only owners can turn features on or off.';

const READ_ONLY_NOTES: Readonly<Record<string, () => string>> = {
  [OWNERS_ONLY]: m.settings_owners_only,
  [MANAGERS_PLUS]: m.settings_managers_plus,
  [FEATURES_OWNERS]: m.settings_features_owners,
};

/** A read-only note in the UI language (any other text is shown as given). */
export function readOnlyNoteText(text: string): string {
  return READ_ONLY_NOTES[text]?.() ?? text;
}

/** Plan tiers as people read them (the domain's labels, all five tiers). */
export { TIER_LABELS } from '@ocopus/domain/browser';
