/**
 * The client storage registry (PRD 00 `FND-FR-75`). Every key the web app
 * writes is declared here with its scope and when it is cleared; nothing
 * else touches `localStorage`/`sessionStorage`. User keys are prefixed
 * `u:<userId>:`, device keys `device:`, tab keys `session:`.
 */

export type StorageScope = 'user' | 'business' | 'device' | 'customer';
export type ClearOn = 'logout' | 'identity-switch' | 'business-switch' | 'never';

export interface StorageKeyDef {
  readonly name: string;
  readonly storage: 'local' | 'session';
  readonly scope: StorageScope;
  readonly pii: boolean;
  readonly clearOn: ClearOn;
  /** Entries older than this are ignored and deleted when read. */
  readonly maxAgeMs?: number;
}

export const STORAGE_KEYS = {
  /**
   * The online storefront cart, one per slug (PRD 06 ONL-FR-02): menu item
   * and option ids, quantities, the order type and a coupon code. No contact
   * details. Survives the Google sign-in round trip; 7 days. Cleared on
   * customer sign-out (`forgetCarts`, QA-8 P3-4).
   */
  storeCart: {
    name: 'store-cart',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  },
  /**
   * A random id for this browser, sent on QR ordering calls so the
   * restaurant's limits and spam blocks can tell devices apart (BE-OO-27).
   * Not personal data; never cleared.
   */
  storeDevice: {
    name: 'store-device',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * The guest host's "Your places" (CX3, consumer-pages-plan v2 §4.1): the
   * businesses this browser opened (slug, public name and logo, when), at
   * most 12, newest first, removable one by one or all at once from the hub.
   * Public business data only; the hub's signed-out view is built from it.
   * 90 days after the last visit.
   */
  guestPlaces: {
    name: 'guest-places',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 90 * 24 * 60 * 60 * 1000,
  },
  /**
   * Orders this browser placed and can still follow (CX3, the live-order
   * pill): the tracking token, the business's public name and slug, the
   * order number and its last seen status. No contact details, but the
   * token is a credential for that order's tracker: cleared on customer
   * sign-out (`forgetFollowedOrders`), and an entry leaves when its order
   * closes or after 24 hours.
   */
  guestOrders: {
    name: 'guest-orders',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 24 * 60 * 60 * 1000,
  },
  /**
   * Orders whose review sheet already opened by itself on this device (CX9,
   * consumer-pages-plan v2 §7.1: "opens once, dismissible"): order ids only,
   * at most 50, never the tracking token (a credential). Not personal data.
   * Cleared with the guest's history and on customer sign-out; 30 days (the
   * review window).
   */
  reviewAsked: {
    name: 'review-asked',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  },
  /**
   * A random id for a public order board screen, sent as `x-board-device`
   * so two TVs behind one address don't share the board's rate limit.
   * Not personal data and not a credential; never cleared.
   */
  boardDevice: {
    name: 'board-device',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * Planned-maintenance windows this device dismissed in the tenant shell
   * (the start times, newest last, at most a few). A new window shows again.
   * Announcement dismissals are stored by the API per user, not here.
   */
  plannedNoticeDismissed: {
    name: 'planned-notice-dismissed',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  },
  /**
   * Pricing v3 P3 follow-up (decision 2026-10-24): the owner hid the
   * grandfather / comp grant notice in the tenant shell. One key per
   * business, grant end and milestone (`<businessId>|<source>|<end>|<stage>`),
   * newest last, at most 20: hiding it in the 30-day window lasts until the
   * 7-day mark, which shows once more, and the last day shows again. Ids and
   * dates only; 120 days.
   */
  grantBannerDismissed: {
    name: 'grant-banner-dismissed',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 120 * 24 * 60 * 60 * 1000,
  },
  /**
   * CX7: the guest's "Deliver to" spot, one per slug: the map pin and the
   * address lines they typed (their own address, on their own device), so
   * the menu, cart and checkout agree and a reload keeps it. Cleared on
   * customer sign-out (a shared phone) and after 30 days.
   */
  storeDeliverySpot: {
    name: 'store-delivery-spot',
    storage: 'local',
    scope: 'device',
    pii: true,
    clearOn: 'never',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  },
  /**
   * CX7: the rider page's unsent status moves, one per link (the first
   * characters of the token): statuses, a fail reason and note. Sent when
   * the network is back; a day at most.
   */
  riderQueue: {
    name: 'rider-queue',
    storage: 'local',
    scope: 'device',
    // A fail note may name the customer or their flat until it is sent.
    pii: true,
    clearOn: 'never',
    maxAgeMs: 24 * 60 * 60 * 1000,
  },
  /**
   * CX10: this browser turned guest updates on: the subscription id and its
   * scope, one per order link (first characters of the token) or `account`.
   * Ids only; the push address stays in the browser and (sealed) on the
   * server. A month at most (an order ends long before).
   */
  guestPush: {
    name: 'guest-push',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  },
  /** CX7: the rider switched live location on for this link (this tab only). */
  riderShare: {
    name: 'rider-share',
    storage: 'session',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** The QR table cart, one per slug + table, for the tab only (ONL-FR-02). */
  tableCart: {
    name: 'table-cart',
    storage: 'session',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * A checkout attempt per slug (ONL-FR-26..28): idempotency key, order id,
   * tracking token, gateway step. No PII. Cleared on customer sign-out and
   * when the order is settled; ignored after 2 days.
   */
  storeAttempt: {
    name: 'store-attempt',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 2 * 24 * 60 * 60 * 1000,
  },
  /** Pre-create wizard draft (PRD 02 ONB-FR-25). Business contact data only. */
  onboardingDraft: {
    name: 'onboarding-wizard',
    storage: 'local',
    scope: 'user',
    pii: false,
    clearOn: 'logout',
  },
  /**
   * MAP-2: the places this person picked in place search, per business
   * (`businessScoped`): one-line label, point and Mapbox's place id, at most
   * 5. Staff only (the business's own addresses; never a guest's or
   * customer's): cleared on sign-out, 90 days.
   */
  mapsRecent: {
    name: 'maps-recent',
    storage: 'local',
    scope: 'user',
    pii: true,
    clearOn: 'logout',
    maxAgeMs: 90 * 24 * 60 * 60 * 1000,
  },
  /** `?plan=` from pricing (PRD 01 AUTH-FR-10), 7 days. */
  planIntent: {
    name: 'plan-intent',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  },
  /**
   * Where a sign-up came from (MKT-WEB-3): `src` (the marketing CTA
   * placement) and `utm_source`/`utm_medium`/`utm_campaign`, allowlisted
   * keys with short `[a-z0-9_-]` values only, so no PII. Kept through
   * sign-up, email verification and onboarding; cleared once the first
   * business is created. 7 days.
   */
  signupSource: {
    name: 'signup-source',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  },
  /** Sign-up consent choices until the first session (AUTH-FR-09). No PII. */
  pendingSignupConsent: {
    name: 'pending-signup-consent',
    storage: 'session',
    scope: 'device',
    pii: false,
    clearOn: 'logout',
  },
  /**
   * The plan a business's checkout is heading to (PRD 18 BIL-FR-07), so the
   * result page can tell the new plan from the old. Narrowed per business
   * with `billingTargetKey(businessId)` (`billing.targetPlan.<id>`). Cleared
   * on confirmation; ignored after 24 h.
   */
  billingTarget: {
    name: 'billing.targetPlan',
    storage: 'session',
    scope: 'user',
    pii: false,
    clearOn: 'logout',
    maxAgeMs: 24 * 60 * 60 * 1000,
  },
  /**
   * The open POS sale per user + business (PRD 03 POS-FR-14): line
   * references, order type, table, `customerId`, discount and the create
   * attempt key. No customer name, phone or email, and no prices.
   */
  posCart: {
    name: 'pos-cart',
    storage: 'local',
    scope: 'user',
    pii: false,
    clearOn: 'logout',
    maxAgeMs: 18 * 60 * 60 * 1000,
  },
  /**
   * QA P1-8: the order type this till last started a sale as, per business
   * (`dine_in` / `takeaway`). Wins over the business default on this device,
   * so a cafe counter set to takeaway stays on takeaway between sales.
   */
  posOrderType: {
    name: 'pos-order-type',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * QA P2-2: sales parked on this till (Hold), per business: the carts as
   * the open sale stores them, plus a label and when each was held. No
   * customer name, phone or email, and no prices. Per cashier, like the
   * open sale, so sign-out clears them.
   */
  posParked: {
    name: 'pos-parked',
    storage: 'local',
    scope: 'user',
    pii: false,
    clearOn: 'logout',
    maxAgeMs: 18 * 60 * 60 * 1000,
  },
  /**
   * The shared device this app install is paired as (NAT-04): its device
   * id, the business it belongs to (id, name, slug, type) and what it opens
   * as. Set on pairing, refreshed from the heartbeat, removed when it is
   * unpaired or revoked. No personal data; survives sign-out on purpose.
   */
  deviceShared: {
    name: 'device-shared',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * "Ready for offline" per business (OFF-04): when this device last saved
   * every family the offline till needs, or which are missing. Business ids,
   * times and family labels only; Account › This device reads it.
   */
  offlineReadiness: {
    name: 'offline-readiness',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  },
  /**
   * OFF-04b: how many outbox commands each business still has to send from
   * this device (business ids and counts only), so an owner's phone keeps
   * draining business A's offline sales while B is open, and a manager
   * demoted since still sends what they took.
   */
  offlineUnsent: {
    name: 'offline-unsent',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  },
  /**
   * Device PIN lockouts not yet uploaded as `audit.event` (OFF-04, §6.5):
   * staff user ids only, at most 20; emptied as they upload.
   */
  offlinePinLockouts: {
    name: 'offline-pin-lockouts',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * OFF-06 (offline-write-brief §8.1, §8.3): money this shared till took
   * offline under its current grant, per tender (`{ grantId, cash, card,
   * upi }`), for the cap check before capture and the MANAGER-only "offline
   * takings" line. Totals only; replaced when the grant changes.
   */
  offlineTakings: {
    name: 'offline-takings',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * OFF-07 (offline-write-brief §9): discounts above 20 % this device gave
   * or a manager approved offline under its current grant (`{ grantId,
   * amount }`), for the per-period limit before capture. A total only, never
   * shown to anyone; replaced when the grant changes.
   */
  offlineApprovedDiscounts: {
    name: 'offline-approved-discounts',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * What this personal phone opens as and the business it last opened
   * (NAT-04), tagged with the user who chose it so someone else signing in
   * starts fresh. Opaque ids and a mode only; survives sign-out.
   */
  devicePersonal: {
    name: 'device-personal',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * Owner home re-lock (NAT-08): `{minutes, pausedAt}`, the chosen minutes in
   * the background before the biometric unlock and when the app last went
   * to the background (so a relaunch after a kill still locks).
   */
  ownerLock: {
    name: 'owner-lock',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * "Save menu photos for offline use" on this device (read-layer-brief
   * §7.4): `'off'` turns the menu photo prefetch off; absent = on.
   */
  photoPrefetch: {
    name: 'photo-prefetch',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Till tile density on this device: `auto` (by the menu's photos), `photo` or `compact`. */
  posTileDensity: {
    name: 'pos-tile-density',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * This device's printers (TAURI-05 / NAT-05, tauri-offline-brief §3.10):
   * each printer's transport address (LAN IP:port, Bluetooth MAC, USB
   * vendor/product), name, paper width, the receipt printer, the kitchen
   * station → KOT printer map and the cash drawer switch. Device config in
   * phase 1 (a business setting later); no personal data; survives sign-out.
   */
  devicePrinters: {
    name: 'device-printers',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Print the KOT as soon as a takeaway order is created (device default until a business setting exists). */
  posPrintKotOnCreate: {
    name: 'pos-print-kot-on-create',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * LAN-02 (offline-write-brief §10.7): `true` = this till doesn't print KOTs
   * while offline with the outlet hub healthy (the kitchen screens get them
   * through the hub). Unset = print (the default). Ignored with the hub lost.
   */
  hubSkipTillKot: {
    name: 'hub-skip-till-kot',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Kitchen display sound on this device (ORD-FR-58): `true` = muted. */
  kdsMuted: { name: 'kds-muted', storage: 'local', scope: 'device', pii: false, clearOn: 'never' },
  /**
   * QA P3-8: someone turned the kitchen display's sound on on this device, so
   * later loads don't ask again (the first tap anywhere unlocks the audio).
   */
  kdsSoundOn: {
    name: 'kds-sound-on',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Kitchen display theme: `dark` (default, decision 2026-10-07) or `light`. */
  kdsTheme: { name: 'kds-theme', storage: 'local', scope: 'device', pii: false, clearOn: 'never' },
  /** Kitchen display text size: `m` | `l` | `xl` (unset = by screen width). */
  kdsTextSize: {
    name: 'kds-text-size',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Kitchen display all-day panel open. */
  kdsAllDay: {
    name: 'kds-all-day',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Hall board sound (off by default) and theme. */
  hallSound: {
    name: 'hall-sound',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  hallTheme: {
    name: 'hall-theme',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Floor view: `plan` | `cards` (TBL-FR-41; unset = by screen width). */
  tablesView: {
    name: 'tables-view',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Last floor section shown on this device. */
  tablesSection: {
    name: 'tables-section',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Host rail folded on this device (`true` = folded). */
  tablesRailFolded: {
    name: 'tables-rail-folded',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Host view (full-screen floor) chosen on this device (D1). */
  tablesHostView: {
    name: 'tables-host-view',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Cards sort: `number` | `seated` | `bill`. */
  tablesSort: {
    name: 'tables-sort',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Reservations view: `list` | `timeline`. */
  reservationsView: {
    name: 'reservations-view',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Open orders layout: `table` | `by-table` (ORD-FR-07). */
  ordersPendingView: {
    name: 'orders-pending-view',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** Approval alerts muted on this device (ORD-FR-49). */
  approvalMuted: {
    name: 'approval-muted',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * How many staff sessions (browser tabs that opened the staff app) this
   * device has had, for the one-time install hint after the third
   * (pwa-brief §5.1, D-A6). A number; no PII.
   */
  staffSessions: {
    name: 'staff-sessions',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** This tab was counted in `staffSessions` already. */
  staffSessionCounted: {
    name: 'staff-session-counted',
    storage: 'session',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * When the install hint was dismissed on this device (FND-FR-102's
   * persisted dismissal). It never shows again; the menu item stays.
   */
  installHintDismissedAt: {
    name: 'install-hint-dismissed-at',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * The SPA build's device-bound bearer session token (TAURI-02 over the
   * TAURI-03 bearer path), only when the SPA isn't same-origin with the API
   * and so can't use the session cookie. A credential: cleared on sign-out,
   * and useless without this device's signing key. Interim only: the native
   * shells keep it in the OS keystore instead (TAURI-04, NAT-03), behind the
   * same `SessionTokenStore` interface. Never written by the web (cookie) build.
   */
  nativeSessionToken: {
    name: 'native-session-token',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'logout',
  },
  /**
   * The SPA build's registered device id (TAURI-03 personal enrolment): the
   * id it signs requests with. Not a secret (the private key never leaves the
   * key store); kept across sign-out so the device isn't enrolled twice.
   */
  nativeDeviceId: {
    name: 'native-device-id',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /**
   * The native app's push registration (NAT-02): the server subscription id,
   * the signed-in user, the SHA-256 of the OS push token (never the token),
   * the app version and when it last registered. Cleared on sign-out, after
   * the subscription is deleted server-side (pwa-brief §6.9).
   */
  nativePushState: {
    name: 'native-push-state',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'logout',
  },
  /**
   * This browser's Web Push registration (PUSH-07, pwa-brief §6.7): the
   * server subscription id (`pushSubscriptionId`), the signed-in user, the
   * push service endpoint and the VAPID key it was made with (so a rotated
   * endpoint or key moves the same server row), and when it last registered
   * (the daily re-PUT). The endpoint is a capability URL the browser already
   * holds for this origin; no keys or secrets are stored. Cleared on
   * sign-out, after the subscription is deleted server-side (§6.9).
   */
  webPushState: {
    name: 'web-push-state',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'logout',
  },
  /** Whether this device already showed the OS notification prompt (ask once). */
  nativePushPrompted: {
    name: 'native-push-prompted',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
  /** The last signed-in user id, for the identity-switch purge (FND-FR-77). */
  lastUser: {
    name: 'last-user',
    storage: 'local',
    scope: 'device',
    pii: false,
    clearOn: 'never',
  },
} as const satisfies Record<string, StorageKeyDef>;

export type StorageKeyName = keyof typeof STORAGE_KEYS;

/** An IndexedDB store of the local store (`ocopus-local`, read-layer-brief §4.5). */
export interface IdbStoreDef {
  readonly name: string;
  readonly storage: 'idb';
  readonly scope: StorageScope;
  readonly pii: false;
  readonly clearOn: ClearOn;
}

/**
 * IndexedDB stores (FND-FR-75 anticipates `idb`). Only `client-core/local`
 * opens them; nothing else touches `indexedDB` (the native key store in
 * `native/stores.ts` keeps its own database). They hold no PII: class-A data
 * goes in through the persisted projections (`@ocopus/domain`).
 */
export const IDB_STORES = {
  /**
   * The read cache: class-A query data per user + business (namespaced
   * `u/<user>/b/<business>/`). Wiped on sign-out, identity switch, business
   * switch, role or capability change, and a 403 for the business (§9.2).
   */
  readCache: {
    name: 'read-cache',
    storage: 'idb',
    scope: 'business',
    pii: false,
    clearOn: 'business-switch',
  },
  /** Per-user non-extractable value keys; deleted on sign-out (crypto-shred). */
  deviceKeys: {
    name: 'device-keys',
    storage: 'idb',
    scope: 'user',
    pii: false,
    clearOn: 'logout',
  },
  /**
   * The service worker's image reference index (device scope, area
   * `img-index` in `entries`, READ-05): photo keys (`v<ver>/<folder>/<id>`)
   * per `<user>|<business>` and kind, and the image `Accept` header. Wiped
   * with `ocopus-img-v1` on sign-out (`CLEAR_RUNTIME`).
   */
  imageIndex: {
    name: 'img-index',
    storage: 'idb',
    scope: 'device',
    pii: false,
    clearOn: 'logout',
  },
} as const satisfies Record<string, IdbStoreDef>;

/**
 * Device cookies (FND-FR-75), set by the web server, never by page script.
 * Both are device keys: no PII, kept across sign-out, and validated against
 * the signed-in user's own businesses on every use (pwa-brief §4.2).
 */
export const DEVICE_COOKIES = {
  /**
   * The workspace this device last opened, `<type>/<slug>`, so the installed
   * app's `/launch` reopens it. HttpOnly, SameSite=Lax, one year.
   */
  lastWorkspace: { name: 'ocopus_last_ws', httpOnly: true, maxAgeDays: 365 },
  /**
   * The work surface this device last opened (`pos`, `orders`, `kds`,
   * `board` or `other`), so a kitchen tablet's `/launch` reopens the KDS.
   * HttpOnly, SameSite=Lax, one year.
   */
  lastSurface: { name: 'ocopus_last_surface', httpOnly: true, maxAgeDays: 365 },
} as const;

export interface StorageAreas {
  readonly local: Storage | null;
  readonly session: Storage | null;
}

export function storageKey(def: StorageKeyDef, userId?: string): string {
  if (def.scope === 'user') {
    if (!userId) throw new Error(`Storage key "${def.name}" needs a user id`);
    return `u:${userId}:${def.name}`;
  }
  return `${def.storage === 'session' ? 'session' : 'device'}:${def.name}`;
}

/**
 * A user-scope key narrowed to one business (`u:<user>:pos-cart:<business>`),
 * so switching business never shows another business's sale. Logout still
 * clears it with every other `u:` key.
 */
export function businessScoped(def: StorageKeyDef, businessId: string): StorageKeyDef {
  return { ...def, name: `${def.name}:${businessId}` };
}

function area(areas: StorageAreas, def: StorageKeyDef): Storage | null {
  return def.storage === 'session' ? areas.session : areas.local;
}

interface Envelope<T> {
  readonly v: T;
  readonly at: number;
}

export function readStored<T>(
  areas: StorageAreas,
  def: StorageKeyDef,
  userId?: string,
  now: number = Date.now(),
): T | null {
  const store = area(areas, def);
  if (!store) return null;
  const key = storageKey(def, userId);
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Envelope<T>;
    if (!parsed || typeof parsed !== 'object' || !('v' in parsed)) {
      store.removeItem(key);
      return null;
    }
    if (def.maxAgeMs !== undefined && now - parsed.at > def.maxAgeMs) {
      store.removeItem(key);
      return null;
    }
    return parsed.v;
  } catch {
    return null;
  }
}

export function writeStored<T>(
  areas: StorageAreas,
  def: StorageKeyDef,
  value: T,
  userId?: string,
  now: number = Date.now(),
): void {
  const store = area(areas, def);
  if (!store) return;
  try {
    store.setItem(
      storageKey(def, userId),
      JSON.stringify({ v: value, at: now } satisfies Envelope<T>),
    );
  } catch {
    // Storage full or blocked (private mode): the draft is a convenience only.
  }
}

export function removeStored(areas: StorageAreas, def: StorageKeyDef, userId?: string): void {
  const store = area(areas, def);
  try {
    store?.removeItem(storageKey(def, userId));
  } catch {
    /* ignore */
  }
}

/**
 * Logout purge (`FND-FR-76` step 7): every `u:` key (user and business
 * scope) in both areas, plus registered tab keys cleared on logout. Device
 * keys stay.
 */
export function clearUserStorage(areas: StorageAreas): void {
  for (const store of [areas.local, areas.session]) {
    if (!store) continue;
    try {
      const doomed: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith('u:')) doomed.push(key);
      }
      for (const def of Object.values(STORAGE_KEYS) as StorageKeyDef[]) {
        if (def.scope !== 'user' && def.clearOn === 'logout') doomed.push(storageKey(def));
      }
      for (const key of doomed) store.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Identity switch on sign-in (`FND-FR-77`): if another user's keys are left
 * (crash before logout), remove them, then remember the new user.
 */
export function adoptUser(areas: StorageAreas, userId: string): void {
  const last = readStored<string>(areas, STORAGE_KEYS.lastUser);
  if (last && last !== userId) {
    // The new person's own SPA bearer token (just issued by this sign-in)
    // stays: only what the previous person left is removed. Without this a
    // second person could never sign in on an SPA till after a sign-out.
    const token = readStored<string>(areas, STORAGE_KEYS.nativeSessionToken);
    clearUserStorage(areas);
    if (token) writeStored(areas, STORAGE_KEYS.nativeSessionToken, token);
  }
  writeStored(areas, STORAGE_KEYS.lastUser, userId);
}

/** The browser's storage areas, or nulls on the server / when blocked. */
export function browserStorage(): StorageAreas {
  try {
    return {
      local: typeof localStorage === 'undefined' ? null : localStorage,
      session: typeof sessionStorage === 'undefined' ? null : sessionStorage,
    };
  } catch {
    return { local: null, session: null };
  }
}

// ── Plan intent (PRD 01 AUTH-FR-10) ─────────────────────────────────────

/** Keep a `?plan=` slug from pricing if it is a known plan; unknown slugs are dropped. */
export function rememberPlanIntent(
  areas: StorageAreas,
  slug: string | null | undefined,
  knownSlugs: readonly string[],
): void {
  const s = slug?.trim().toLowerCase();
  if (s && knownSlugs.includes(s)) writeStored(areas, STORAGE_KEYS.planIntent, s);
}

/** Read and clear the plan intent (it is used once, after the first launch). */
export function takePlanIntent(areas: StorageAreas): string | null {
  const plan = readStored<string>(areas, STORAGE_KEYS.planIntent);
  removeStored(areas, STORAGE_KEYS.planIntent);
  return plan;
}

// ── Sign-up source (MKT-WEB-3) ──────────────────────────────────────────

/** The query keys a sign-up source may carry; anything else is ignored. */
export const SIGNUP_SOURCE_KEYS = ['src', 'utm_source', 'utm_medium', 'utm_campaign'] as const;
export type SignupSourceKey = (typeof SIGNUP_SOURCE_KEYS)[number];
export type SignupSource = Partial<Record<SignupSourceKey, string>>;

const SIGNUP_SOURCE_VALUE = /^[a-z0-9_-]{1,64}$/;

/**
 * The allowlisted, low-cardinality attribution keys of a sign-up URL, or
 * null when none is usable. Values are trimmed and lower-cased; one that
 * isn't `[a-z0-9_-]{1,64}` afterwards (an email, free text) is dropped.
 */
export function parseSignupSource(params: URLSearchParams): SignupSource | null {
  const out: SignupSource = {};
  for (const key of SIGNUP_SOURCE_KEYS) {
    const value = params.get(key)?.trim().toLowerCase();
    if (value && SIGNUP_SOURCE_VALUE.test(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** Keep the sign-up source from `/register`'s URL; a URL without one keeps the stored one. */
export function rememberSignupSource(areas: StorageAreas, params: URLSearchParams): void {
  const source = parseSignupSource(params);
  if (source) writeStored(areas, STORAGE_KEYS.signupSource, source);
}

/** Read and clear the sign-up source (used once, when the first business is created). */
export function takeSignupSource(areas: StorageAreas): SignupSource | null {
  const source = readStored<SignupSource>(areas, STORAGE_KEYS.signupSource);
  removeStored(areas, STORAGE_KEYS.signupSource);
  return source;
}
