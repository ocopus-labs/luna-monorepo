import { USER_ROLES, type UserRole } from './roles';

/**
 * Push notifications (pwa-brief §6, native-apps-brief §6): one `push` module,
 * three channels. Shared by the API (recipients, prefs validation, payloads)
 * and the clients (registration, Android notification channels, the
 * Settings › Notifications screen).
 *
 * Push is a nudge, never the system of record: orders still arrive by socket
 * and poll. **No payload ever carries money, for any role** (lock screens are
 * public, and STAFF never see totals), and no customer name, phone, address
 * or order items (D-B7).
 */

/** Delivery channels (native-apps-brief §6.1). Desktop Tauri apps use local notifications: none. */
export const PUSH_CHANNELS = ['webpush', 'fcm', 'apns'] as const;
export type PushChannel = (typeof PUSH_CHANNELS)[number];

/** The OS a subscription runs on (a label for "Other devices"; never trusted). */
export const PUSH_PLATFORMS = [
  'android',
  'ios',
  'ipados',
  'macos',
  'windows',
  'linux',
  'chromeos',
  'other',
] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** The browser of a `webpush` subscription. */
export const PUSH_BROWSERS = ['chrome', 'edge', 'firefox', 'safari', 'samsung', 'other'] as const;
export type PushBrowser = (typeof PUSH_BROWSERS)[number];

/**
 * Android notification channels the app creates at first run
 * (native-apps-brief §6.6). The ids are permanent: Android keeps a user's
 * per-channel settings by id, so renaming one loses them.
 * `importance` is Android's scale (4 high: sound and heads-up, 3 default,
 * 2 low: no sound).
 */
export const ANDROID_NOTIFICATION_CHANNELS = [
  {
    id: 'orders',
    name: 'Orders',
    description: 'New QR orders, orders waiting for a manager, orders ready and table calls.',
    importance: 4,
  },
  {
    id: 'approvals',
    name: 'Approvals',
    description: 'A till asks you to approve a discount, void or refund.',
    importance: 4,
  },
  {
    id: 'summaries',
    name: 'Summaries',
    description: "Yesterday's summary is ready.",
    importance: 2,
  },
  {
    id: 'stock',
    name: 'Stock',
    description: 'Stock count variances and low stock.',
    importance: 3,
  },
  {
    id: 'device',
    name: 'Device',
    description: 'A till, printer or app on this business needs attention.',
    importance: 3,
  },
] as const;
export type AndroidNotificationChannelId = (typeof ANDROID_NOTIFICATION_CHANNELS)[number]['id'];

export type PushUrgency = 'high' | 'normal' | 'low';

/** The event keys stored in `push_subscription_businesses.events` (a missing key = the default). */
export const PUSH_EVENT_KEYS = [
  'qr_waiting',
  'manager_approval',
  'order_ready',
  'count_variance',
  'low_stock',
  'waiter_call',
  'daily_summary',
  'approval_request',
  'device_attention',
] as const;
export type PushEventKey = (typeof PUSH_EVENT_KEYS)[number];

export interface PushEventInfo {
  /** The briefs' id (E1–E9). */
  readonly id: `E${number}`;
  readonly label: string;
  readonly description: string;
  /**
   * Roles that may receive it at all (and so see its toggle). The resolver
   * narrows further per event (the accept predicate, the waiter, shifts).
   */
  readonly roles: readonly UserRole[];
  /** On unless the user turned it off; `defaultOnFor` narrows it to roles. */
  readonly defaultOn: boolean;
  readonly defaultOnFor?: readonly UserRole[];
  /** The feature slug that must be on for the business (feature-registry), or null. */
  readonly feature: string | null;
  readonly androidChannel: AndroidNotificationChannelId;
  readonly ttlSeconds: number;
  readonly urgency: PushUrgency;
  /** iOS `interruption-level: time-sensitive`, FCM `priority: HIGH`. */
  readonly timeSensitive: boolean;
  /**
   * False while nothing produces it yet (its feature or brief item hasn't
   * shipped): hidden from the prefs screen, never sent.
   */
  readonly produced: boolean;
}

const OWNERS = [USER_ROLES.FRANCHISE_OWNER, USER_ROLES.RESTAURANT_OWNER] as const;
const MANAGERS_UP = [...OWNERS, USER_ROLES.MANAGER] as const;
const FLOOR_UP = [...MANAGERS_UP, USER_ROLES.STAFF] as const;

/**
 * The event catalogue (pwa-brief §6.2 E1–E5, native-apps-brief §6.3 E6–E9).
 * Copy is in `apps/api` `push-payload.ts`; the toggles' labels are here.
 */
export const PUSH_EVENTS: Readonly<Record<PushEventKey, PushEventInfo>> = {
  qr_waiting: {
    id: 'E1',
    label: 'New QR orders',
    description: "When a table orders and it's waiting for someone to accept.",
    roles: FLOOR_UP,
    defaultOn: true,
    feature: 'qr-ordering',
    androidChannel: 'orders',
    ttlSeconds: 600,
    urgency: 'high',
    timeSensitive: true,
    produced: true,
  },
  manager_approval: {
    id: 'E2',
    label: 'Waiting for a manager',
    description:
      'Orders only a manager can accept, and QR orders still waiting after 3 minutes.',
    roles: MANAGERS_UP,
    defaultOn: true,
    feature: null,
    androidChannel: 'orders',
    ttlSeconds: 900,
    urgency: 'high',
    timeSensitive: true,
    produced: true,
  },
  order_ready: {
    id: 'E3',
    label: 'Order ready',
    description: 'When an order you took is ready at the pass.',
    roles: FLOOR_UP,
    defaultOn: true,
    feature: null,
    androidChannel: 'orders',
    ttlSeconds: 300,
    urgency: 'high',
    timeSensitive: true,
    produced: true,
  },
  count_variance: {
    id: 'E4',
    label: 'Stock count variance',
    description: 'When a posted count is over your alert limit.',
    roles: OWNERS,
    defaultOn: true,
    feature: 'inventory',
    androidChannel: 'stock',
    ttlSeconds: 21_600,
    urgency: 'normal',
    timeSensitive: false,
    produced: true,
  },
  low_stock: {
    id: 'E5',
    label: 'Low stock',
    description: 'Once a day per item, when stock runs low.',
    roles: MANAGERS_UP,
    defaultOn: false,
    feature: 'inventory',
    androidChannel: 'stock',
    ttlSeconds: 21_600,
    urgency: 'low',
    timeSensitive: false,
    produced: true,
  },
  waiter_call: {
    id: 'E6',
    label: 'Table calls',
    description: 'When a guest taps "Call staff" on the table QR page.',
    roles: [USER_ROLES.STAFF],
    defaultOn: true,
    feature: 'qr-ordering',
    androidChannel: 'orders',
    ttlSeconds: 120,
    urgency: 'high',
    timeSensitive: true,
    produced: true,
  },
  daily_summary: {
    id: 'E7',
    label: "Yesterday's summary",
    description: 'When the summary of the last business day is ready. Figures stay in the app.',
    // Never STAFF or ACCOUNTANT (native-apps-brief §6.3). Managers are in
    // because their role sees revenue (`canSeeRevenue` is role-based; there
    // is no per-member finance permission yet); they must opt in (owners
    // only are on by default). The resolver checks the roles again.
    roles: MANAGERS_UP,
    defaultOn: true,
    defaultOnFor: OWNERS,
    feature: null,
    androidChannel: 'summaries',
    ttlSeconds: 43_200,
    urgency: 'low',
    timeSensitive: false,
    produced: true,
  },
  approval_request: {
    id: 'E8',
    label: 'Approval requests',
    description: 'When a till asks you to approve a discount.',
    roles: MANAGERS_UP,
    defaultOn: true,
    defaultOnFor: OWNERS,
    feature: null,
    androidChannel: 'approvals',
    ttlSeconds: 300,
    urgency: 'high',
    timeSensitive: true,
    // BE-NAT-01 (NAT-08): a till's remote approval request.
    produced: true,
  },
  device_attention: {
    id: 'E9',
    label: 'Devices needing attention',
    description:
      'A till with unsynced sales or an offline discount outside its limits, a printer offline, or an app too old to run.',
    roles: MANAGERS_UP,
    defaultOn: true,
    feature: null,
    androidChannel: 'device',
    ttlSeconds: 3_600,
    urgency: 'normal',
    timeSensitive: false,
    // First producer: OFF-07 (offline discounts or approvals outside the
    // device limits). NAT-12 (outbox) and NAT-05 (printers) add more.
    produced: true,
  },
};

/** Whether `key` is one of ours (the prefs JSON is validated against this). */
export function isPushEventKey(key: string): key is PushEventKey {
  return (PUSH_EVENT_KEYS as readonly string[]).includes(key);
}

/** Whether a member with `role` may receive `key` (and so see and set its toggle). */
export function pushEventAllowedForRole(key: PushEventKey, role: string | null | undefined): boolean {
  if (!role) return false;
  return (PUSH_EVENTS[key].roles as readonly string[]).includes(role);
}

/** The default for one role: `defaultOnFor` narrows `defaultOn`. */
export function pushEventDefaultFor(key: PushEventKey, role: string | null | undefined): boolean {
  const info = PUSH_EVENTS[key];
  if (!info.defaultOn) return false;
  if (!info.defaultOnFor) return true;
  return !!role && (info.defaultOnFor as readonly string[]).includes(role);
}

/**
 * Whether the event is on for this device and business: the stored toggle,
 * else the role default. Unknown values never turn an event on.
 */
export function pushEventEnabled(
  key: PushEventKey,
  role: string | null | undefined,
  stored: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  const value = stored?.[key];
  if (typeof value === 'boolean') return value;
  return pushEventDefaultFor(key, role);
}

/** Limits (pwa-brief §6.3, §6.5). */
export const PUSH_LIMITS = {
  /** Subscriptions per user; the least recently reached is evicted. */
  maxSubscriptionsPerUser: 10,
  /** Pushes per user per business per hour; over it, one "N more alerts" summary. */
  perUserPerHour: 30,
  /** Pushes per business per hour; over it, stop (abuse brake). */
  perBusinessPerHour: 1000,
  /** Consecutive non-prune failures before a subscription is disabled. */
  disableAfterFailures: 5,
  /** E1 → E2 escalation delay. */
  escalationMs: 3 * 60_000,
  /** A STAFF member with no shift in this long falls back to opening hours (D-B5). */
  shiftLookbackDays: 30,
  deviceLabelMax: 60,
} as const;

/** `HH:mm` (quiet hours, business timezone). */
export const PUSH_QUIET_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
