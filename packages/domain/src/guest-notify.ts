/**
 * Guest notifications (consumer-pages-plan v2 §10, CX10): what a guest can
 * hear about, on which channel, and the switches that keep the not-yet-live
 * channels off.
 *
 * - **Types**: order updates, booking updates, replies to the guest's review.
 *   Offers are not a type here: marketing stays opt-in per business (the
 *   per-restaurant `Customer` consent), and Luna sends none of its own.
 * - **Channels**: email (only to a verified account email), web push (only
 *   after the guest tapped "Get updates" and the browser asked), SMS (the
 *   existing order texts). WhatsApp comes later (Meta templates).
 * - **Preferences** live on the account (`end_customers.notify_prefs`): a
 *   missing key means on, so a guest who never opened the page gets every
 *   transactional message, and switching one off stops only that one.
 *
 * Transactional messages need no consent (DPDP s.7(a) "specified purpose"),
 * but every switch here is honoured; review replies carry an unsubscribe.
 */

export const GUEST_NOTIFY_TYPES = ['orders', 'bookings', 'reviewReplies'] as const;
export type GuestNotifyType = (typeof GUEST_NOTIFY_TYPES)[number];

export const GUEST_NOTIFY_CHANNELS = ['email', 'push', 'sms'] as const;
export type GuestNotifyChannel = (typeof GUEST_NOTIFY_CHANNELS)[number];

/** The channels each type can use (a review reply is never texted). */
export const GUEST_NOTIFY_MATRIX: Readonly<Record<GuestNotifyType, readonly GuestNotifyChannel[]>> = {
  orders: ['email', 'push', 'sms'],
  bookings: ['email', 'push', 'sms'],
  reviewReplies: ['email', 'push'],
};

/** Per type, per channel: `false` = off. Missing = on. */
export type GuestNotifyPrefs = {
  readonly [T in GuestNotifyType]: { readonly [C in GuestNotifyChannel]?: boolean };
};

/** Everything on (the default for an account that never chose). */
export function defaultGuestNotifyPrefs(): GuestNotifyPrefs {
  const out = {} as Record<GuestNotifyType, Partial<Record<GuestNotifyChannel, boolean>>>;
  for (const t of GUEST_NOTIFY_TYPES) {
    out[t] = Object.fromEntries(GUEST_NOTIFY_MATRIX[t].map((c) => [c, true]));
  }
  return out as GuestNotifyPrefs;
}

/**
 * Read stored preferences leniently: unknown types/channels dropped, a
 * channel a type can't use dropped, anything not exactly `false` is on.
 */
export function resolveGuestNotifyPrefs(raw: unknown): GuestNotifyPrefs {
  const base = defaultGuestNotifyPrefs() as Record<GuestNotifyType, Record<string, boolean>>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base as GuestNotifyPrefs;
  for (const t of GUEST_NOTIFY_TYPES) {
    const row = (raw as Record<string, unknown>)[t];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    for (const c of GUEST_NOTIFY_MATRIX[t]) {
      if ((row as Record<string, unknown>)[c] === false) base[t][c] = false;
    }
  }
  return base as GuestNotifyPrefs;
}

/** True when the guest allows this type on this channel (and the type uses it at all). */
export function guestNotifyAllows(
  prefs: GuestNotifyPrefs | null | undefined,
  type: GuestNotifyType,
  channel: GuestNotifyChannel,
): boolean {
  if (!GUEST_NOTIFY_MATRIX[type].includes(channel)) return false;
  if (!prefs) return true;
  return prefs[type]?.[channel] !== false;
}

/**
 * What is stored: only the switches that are off (`{orders: {email: false}}`),
 * so a new channel or type later defaults to on without a migration.
 */
export function compactGuestNotifyPrefs(prefs: GuestNotifyPrefs): Record<string, Record<string, false>> {
  const out: Record<string, Record<string, false>> = {};
  for (const t of GUEST_NOTIFY_TYPES) {
    for (const c of GUEST_NOTIFY_MATRIX[t]) {
      if (prefs[t]?.[c] === false) (out[t] ??= {})[c] = false;
    }
  }
  return out;
}

/** The guest push events (one per moment a guest cares about; plan §10 table). */
export const GUEST_PUSH_EVENTS = [
  'order_accepted',
  'order_ready',
  'order_out_for_delivery',
  'order_delivered',
  'order_cancelled',
  'refund_started',
  'review_reply',
  'booking_requested',
  'booking_confirmed',
  'booking_cancelled',
] as const;
export type GuestPushEvent = (typeof GUEST_PUSH_EVENTS)[number];

/** The guest email messages (plan §10: placed with a receipt link, cancelled/refund, bookings, reply). */
export const GUEST_EMAIL_MESSAGES = [
  'order_placed',
  'order_cancelled',
  'refund_started',
  'review_reply',
  'booking_requested',
  'booking_confirmed',
  'booking_cancelled',
] as const;
export type GuestEmailMessage = (typeof GUEST_EMAIL_MESSAGES)[number];

/** Which preference type each message belongs to. */
export function guestNotifyTypeOf(message: GuestPushEvent | GuestEmailMessage): GuestNotifyType {
  if (message === 'review_reply') return 'reviewReplies';
  if (message.startsWith('booking_')) return 'bookings';
  return 'orders';
}

export const GUEST_PUSH_LIMITS = {
  /** Push devices per account; the least recently used is evicted. */
  maxPerAccount: 10,
  /** Browsers following one order by its link (a family at one table). */
  maxPerOrder: 5,
  /** Consecutive failures before a guest subscription is dropped. */
  dropAfterFailures: 5,
} as const;

/**
 * The channels that wait on a registration with someone else (DLT for
 * Indian SMS templates, Meta for WhatsApp templates). Each is off unless its
 * env flag says `on`, and even then sends only when its template id is set.
 */
export const GUEST_CHANNEL_FLAGS = {
  /** Text the rider their link (plan §4.9) when the business turned "rider SMS" on. */
  riderSms: 'RIDER_SMS_ENABLE',
  /** Booking requested/confirmed/cancelled texts (CX11). */
  bookingSms: 'BOOKING_SMS_ENABLE',
  /** WhatsApp utility templates to guests (CX-L3). */
  whatsappGuest: 'WHATSAPP_GUEST_ENABLE',
  /** "Your alteration is ready" texts (RX-49). */
  alterationSms: 'ALTERATION_SMS_ENABLE',
  /** Dues reminders with a statement link (RX-69). */
  duesSms: 'DUES_SMS_ENABLE',
} as const;
export type GuestChannelFlag = keyof typeof GUEST_CHANNEL_FLAGS;

/**
 * DLT-registered SMS templates, by key: the env var holding the registered
 * template id. A flag that is on with no id still sends nothing (an Indian
 * operator drops an unregistered text anyway).
 */
export const GUEST_SMS_TEMPLATES = {
  rider_link: { flag: 'riderSms', env: 'SMS_DLT_TEMPLATE_RIDER_LINK' },
  booking_requested: { flag: 'bookingSms', env: 'SMS_DLT_TEMPLATE_BOOKING_REQUESTED' },
  booking_confirmed: { flag: 'bookingSms', env: 'SMS_DLT_TEMPLATE_BOOKING_CONFIRMED' },
  booking_cancelled: { flag: 'bookingSms', env: 'SMS_DLT_TEMPLATE_BOOKING_CANCELLED' },
  alteration_ready: { flag: 'alterationSms', env: 'SMS_DLT_TEMPLATE_ALTERATION_READY' },
  // RX-69: the dues reminder with the statement link. Each language is its
  // own DLT template: `<env>_HI` / `<env>_MR` (see guestSmsTemplateFor).
  dues_reminder: { flag: 'duesSms', env: 'SMS_DLT_TEMPLATE_DUES_REMINDER' },
} as const satisfies Record<string, { flag: GuestChannelFlag; env: string }>;
export type GuestSmsTemplateKey = keyof typeof GUEST_SMS_TEMPLATES;

/**
 * WhatsApp utility templates (plan §19: order placed, accepted, out for
 * delivery, delivered, booking confirmed), by key: the env var with the
 * approved template name and the body parameters in order.
 */
export const GUEST_WHATSAPP_TEMPLATES = {
  order_placed: { env: 'WHATSAPP_TEMPLATE_GUEST_ORDER_PLACED', params: ['business', 'orderNumber', 'trackUrl'] },
  order_accepted: { env: 'WHATSAPP_TEMPLATE_GUEST_ORDER_ACCEPTED', params: ['business', 'orderNumber', 'trackUrl'] },
  order_out_for_delivery: {
    env: 'WHATSAPP_TEMPLATE_GUEST_OUT_FOR_DELIVERY',
    params: ['business', 'orderNumber', 'trackUrl'],
  },
  order_delivered: { env: 'WHATSAPP_TEMPLATE_GUEST_DELIVERED', params: ['business', 'orderNumber'] },
  booking_confirmed: {
    env: 'WHATSAPP_TEMPLATE_GUEST_BOOKING_CONFIRMED',
    params: ['business', 'when', 'partySize', 'bookingUrl'],
  },
  // RX-49: the garment left for alteration is ready to collect.
  alteration_ready: { env: 'WHATSAPP_TEMPLATE_GUEST_ALTERATION_READY', params: ['business', 'ticketNumber'] },
  // RX-69: what is owed and the statement link (a utility template).
  dues_reminder: { env: 'WHATSAPP_TEMPLATE_GUEST_DUES_REMINDER', params: ['business', 'amount', 'statementUrl'] },
} as const satisfies Record<string, { env: string; params: readonly string[] }>;
export type GuestWhatsappTemplateKey = keyof typeof GUEST_WHATSAPP_TEMPLATES;

type Env = Readonly<Record<string, string | undefined>>;

/** A flag reads `on`, `1` or `true` (any case); anything else is off. */
export function guestChannelOn(flag: GuestChannelFlag, env: Env): boolean {
  const raw = env[GUEST_CHANNEL_FLAGS[flag]];
  return typeof raw === 'string' && ['on', '1', 'true'].includes(raw.trim().toLowerCase());
}

/** The DLT template id for a text, or null when its flag is off or no id is set. */
export function guestSmsTemplateId(key: GuestSmsTemplateKey, env: Env): string | null {
  const t = GUEST_SMS_TEMPLATES[key];
  if (!guestChannelOn(t.flag, env)) return null;
  const id = env[t.env]?.trim();
  return id ? id : null;
}

/** The approved WhatsApp template name, or null when the flag is off or none is set. */
export function guestWhatsappTemplate(key: GuestWhatsappTemplateKey, env: Env): string | null {
  if (!guestChannelOn('whatsappGuest', env)) return null;
  const name = env[GUEST_WHATSAPP_TEMPLATES[key].env]?.trim();
  return name ? name : null;
}

/**
 * RX-69: a DLT template is registered per text, so a Hindi or Marathi text
 * needs its own id (`<env>_HI`, `<env>_MR`). Returns the id and the language
 * the text must be written in: the asked language when its id is set, else
 * English on the base id, else null (flag off or nothing registered).
 */
export function guestSmsTemplateFor(
  key: GuestSmsTemplateKey,
  locale: string,
  env: Env,
): { id: string; locale: string } | null {
  const base = guestSmsTemplateId(key, env);
  if (!base) return null;
  if (locale !== 'en') {
    const local = env[`${GUEST_SMS_TEMPLATES[key].env}_${locale.toUpperCase()}`]?.trim();
    if (local) return { id: local, locale };
  }
  return { id: base, locale: 'en' };
}
