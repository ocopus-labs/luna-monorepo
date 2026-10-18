import type { CapabilityReason } from '@ocopus/domain/browser';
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
  | 'guest-pages'
  | 'online-apps'
  | 'kitchen-stations'
  | 'order-board'
  | 'loyalty'
  | 'inventory'
  | 'devices'
  | 'offline'
  | 'features'
  | 'api-keys'
  | 'assistant-usage'
  | 'privacy-requests'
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
    label: 'Business',
    items: [
      {
        id: 'general',
        label: 'General',
        path: '',
        icon: 'store',
        description: 'Name, address, logo and defaults',
      },
      {
        id: 'appearance',
        label: 'Appearance',
        path: '/appearance',
        icon: 'theme',
        description: 'The colour palette your team sees',
      },
      {
        id: 'hours',
        label: 'Opening hours',
        path: '/hours',
        icon: 'time',
        description: 'When you take orders',
      },
      {
        id: 'notifications',
        label: 'Notifications',
        path: '/notifications',
        icon: 'notifications',
        description: 'The daily summary and who gets it',
      },
      {
        id: 'privacy-requests',
        label: 'Privacy requests',
        path: '/privacy-requests',
        icon: 'privacy',
        description: 'Guests asking to see or erase their data',
      },
    ],
  },
  {
    id: 'money',
    label: 'Money',
    items: [
      {
        id: 'payment-methods',
        label: 'Payment methods',
        path: '/payment-methods',
        icon: 'cash',
        description: 'What the till accepts',
      },
      {
        id: 'credentials',
        label: 'Payment gateways',
        path: '/payments/credentials',
        icon: 'card',
        description: 'Razorpay and Stripe keys',
      },
      {
        id: 'payments',
        label: 'UPI and QR ordering',
        path: '/payments',
        icon: 'qr',
        description: 'UPI collection and table ordering rules',
      },
      {
        id: 'tax',
        label: 'Tax and charges',
        path: '/tax',
        icon: 'percent',
        description: 'GST and the service charge',
      },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    items: [
      {
        id: 'online-ordering',
        label: 'Online store',
        path: '/online-ordering',
        icon: 'takeaway',
        description: 'Your takeaway storefront',
      },
      {
        id: 'guest-pages',
        label: 'Guest pages',
        path: '/guest-pages',
        icon: 'palette',
        description: 'Look of your QR menu and online store',
      },
      {
        id: 'online-apps',
        label: 'Online apps',
        path: '/online-apps',
        icon: 'smartphone',
        description: 'Swiggy and Zomato orders on the till',
      },
      {
        id: 'kitchen-stations',
        label: 'Kitchen routing',
        path: '/kitchen-stations',
        icon: 'kitchen',
        description: 'Which station gets which KOT',
      },
      {
        id: 'order-board',
        label: 'Order board',
        path: '/order-board',
        icon: 'order-board',
        description: 'Order numbers on a screen for customers',
      },
      {
        id: 'loyalty',
        label: 'Loyalty',
        path: '/loyalty',
        icon: 'loyalty',
        description: 'Points customers earn and spend',
      },
      {
        id: 'inventory',
        label: 'Inventory',
        path: '/inventory',
        icon: 'inventory',
        description: 'Stock from sales, sold out by stock',
      },
      {
        id: 'devices',
        label: 'Devices',
        path: '/devices',
        icon: 'device-tablet',
        description: 'Tills, kitchen screens and waiter phones',
      },
      {
        id: 'offline',
        label: 'Offline',
        path: '/offline',
        icon: 'wifi-off',
        description: 'Selling when the internet is down',
      },
    ],
  },
  {
    id: 'platform',
    label: 'Platform',
    items: [
      {
        id: 'features',
        label: 'Features',
        path: '/features',
        icon: 'layers',
        description: 'What this business runs',
      },
      {
        id: 'assistant-usage',
        label: 'Assistant usage',
        path: '/assistant-usage',
        icon: 'assistant',
        description: 'Messages used against the allowance',
      },
      {
        id: 'api-keys',
        label: 'API keys',
        path: '/api-keys',
        icon: 'key',
        description: 'Keys for integrations and the assistant',
      },
      {
        id: 'billing',
        label: 'Plan and billing',
        path: '/billing',
        icon: 'billing',
        description: 'This business’s plan, invoices and GST details',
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

export function visibleRail(access: SettingsAccess): RailGroup[] {
  return SETTINGS_RAIL.map((g) => ({
    ...g,
    items: g.items.filter((i) => access.sections[i.id].read),
  })).filter((g) => g.items.length > 0);
}

/** "Only owners can change this." from the write roles of a section. */
export const OWNERS_ONLY = 'Only owners can change this.';
export const MANAGERS_PLUS = 'Only owners and managers can change this.';
export const FEATURES_OWNERS = 'Only owners can turn features on or off.';

/** Plan tiers as people read them (the domain's labels, all five tiers). */
export { TIER_LABELS } from '@ocopus/domain/browser';
