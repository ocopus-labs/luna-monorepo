/**
 * Offline write commands (OFF-03a, offline-write-brief §3.2–§3.7).
 *
 * A device records **commands**, not state: each user action is one command,
 * signed at capture with the device key over its canonical bytes, hash-
 * chained per device, kept in the durable outbox and replayed later in `seq`
 * order through `POST /business/:businessId/sync/commands` into the same
 * service methods the online app uses. The server re-validates everything,
 * deduplicates by command id and answers each command on its own.
 *
 * Shared by the API (verifying, applying), the devices and the hub, so all of
 * them use the same shapes, limits and signed bytes. Pure: no Node `Buffer`,
 * no DOM types, no hashing (callers hash the signing input with their own
 * SHA-256: Node `crypto` on the server, WebCrypto on a device).
 */

import { canonicalJson } from './canonical';
import { INSTANT_SALE_MAX_TENDERS } from './orders';

export const OFFLINE_COMMAND_VERSION = 1 as const;

export const OFFLINE_COMMAND_KINDS = [
  'order.create',
  'order.addItems',
  'order.kot',
  'order.voidItem',
  'order.discount',
  'order.status',
  'kds.itemStatus',
  'payment.record',
  'audit.event',
  // LAN-02 (§10.4): only while the outlet hub is authority (one writer sees
  // every order), each naming that hub in `payload.offline.hub`.
  'order.transfer',
  'order.merge',
] as const;
export type OfflineCommandKind = (typeof OFFLINE_COMMAND_KINDS)[number];

/**
 * ORD-4 (foundations plan §4): money going back is online only. A return
 * prices its lines from the server's stored invoice and issues credit notes
 * in the refund's transaction, and a refund must be checked against what the
 * payments still hold, so neither can be captured on a device and replayed
 * later. The sync path answers these kinds `rejected` with
 * `OFFLINE_RETURN_NOT_ALLOWED` (a clearer answer than an unknown kind).
 */
export const OFFLINE_REFUSED_COMMAND_KINDS = [
  'order.return',
  'payment.refund',
  // RX-31: a receipt against a customer's account is checked against what
  // the account owes under the customer's lock, so it is online only, as is
  // the `on_account` tender (refused inside `payment.record` / an instant
  // sale with `ON_ACCOUNT_OFFLINE_NOT_ALLOWED`).
  'customer.receipt',
  // RX-48: stored value is held by the server. A wallet top-up and a gift
  // voucher sale (and its void) are online only, as are the `store_credit`
  // and `gift_voucher` tenders (refused inside `payment.record` / an instant
  // sale with `WALLET_OFFLINE_NOT_ALLOWED` / `VOUCHER_OFFLINE_NOT_ALLOWED`).
  'wallet.topUp',
  'voucher.issue',
  // RX-49: an alteration ticket takes its number, its separate bill and the
  // customer's notice from the server, so it is online only (the till hides
  // "Add alteration" while offline).
  'alteration.create',
  // CQ-26: putting a customer on an existing unpaid bill checks the customer
  // belongs to this business and the bill is still open, under the order's
  // lock, so it is online only (the till hides "Attach customer" offline).
  'order.attachCustomer',
] as const;

export type OfflineRefusalCode =
  | 'OFFLINE_RETURN_NOT_ALLOWED'
  | 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED'
  | 'WALLET_OFFLINE_NOT_ALLOWED'
  | 'VOUCHER_OFFLINE_NOT_ALLOWED'
  | 'ALTERATION_OFFLINE_NOT_ALLOWED'
  | 'ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED';

/** RX-31: the answer the sync path gives a refused command of each kind. */
export function offlineRefusalCode(kind: string): OfflineRefusalCode {
  if (kind === 'customer.receipt') return 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED';
  if (kind === 'wallet.topUp') return 'WALLET_OFFLINE_NOT_ALLOWED';
  if (kind === 'voucher.issue') return 'VOUCHER_OFFLINE_NOT_ALLOWED';
  if (kind === 'alteration.create') return 'ALTERATION_OFFLINE_NOT_ALLOWED';
  if (kind === 'order.attachCustomer') return 'ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED';
  return 'OFFLINE_RETURN_NOT_ALLOWED';
}

/**
 * RX-48: the tender a device must never capture into its outbox (stored
 * value lives on the server), with the code to refuse it with. Null for a
 * tender that isn't stored value.
 */
export function storedValueOfflineRefusal(
  method: string | null | undefined,
): 'WALLET_OFFLINE_NOT_ALLOWED' | 'VOUCHER_OFFLINE_NOT_ALLOWED' | null {
  if (method === 'store_credit') return 'WALLET_OFFLINE_NOT_ALLOWED';
  if (method === 'gift_voucher') return 'VOUCHER_OFFLINE_NOT_ALLOWED';
  return null;
}

export function isOfflineRefusedCommandKind(v: unknown): boolean {
  return (
    typeof v === 'string' &&
    (OFFLINE_REFUSED_COMMAND_KINDS as readonly string[]).includes(v)
  );
}

export function isOfflineCommandKind(v: unknown): v is OfflineCommandKind {
  return (
    typeof v === 'string' &&
    (OFFLINE_COMMAND_KINDS as readonly string[]).includes(v)
  );
}

/** `grantId` of a command captured while online (principle 4: one path). */
export const OFFLINE_ONLINE_GRANT = 'online';

export const OFFLINE_SYNC_LIMITS = {
  /** Commands per batch (§3.6). */
  maxCommands: 50,
  /** Request body per batch, bytes (§3.6). */
  maxBatchBytes: 1_000_000,
  /** One command's canonical bytes. */
  maxCommandBytes: 64 * 1024,
  /** `dependsOn` entries per command. */
  maxDependsOn: 32,
  /**
   * How far `capturedAt` may sit outside the grant's `[iat, exp]` before the
   * server flags `clock_suspect` (§6.4), and the grace past `exp` (§3.6).
   */
  clockToleranceMs: 10 * 60_000,
  /**
   * A command captured online must reach the server within this long of its
   * `capturedAt` (it was sent at once; anything older went through the
   * offline path and needs a grant).
   */
  onlineMaxAgeMs: 15 * 60_000,
  /** 5xx answers to one command, while others succeed, before it is `stuck` (§3.7). */
  stuckAfterFailures: 3,
} as const;

/** Per-command answers (§3.6). */
export const OFFLINE_OUTCOMES = [
  'applied',
  'replayed',
  'applied_with_flags',
  'rejected',
  'deferred',
  'retry',
] as const;
export type OfflineOutcome = (typeof OFFLINE_OUTCOMES)[number];

/**
 * Flags the server puts on an order (and in the command's result) for the
 * manager review queue (§4.8). OFF-03a adds three, all for a sale that
 * happened and is still recorded: `cash_over_offline_cap` (cash above the
 * device's per-period cap), `overpaid_offline` (more cash than the server's
 * bill: the excess is owed back) and `plan_limit_exceeded` (an offline sale
 * past the plan's monthly bills).
 */
export const OFFLINE_FLAGS = [
  'repriced',
  'priced_from_offline_menu',
  'oversold',
  'sold_while_unavailable',
  'item_deleted',
  'table_unseatable',
  'redirected_to_merged_order',
  'discount_over_offline_cap',
  'cash_over_offline_cap',
  'overpaid_offline',
  'plan_limit_exceeded',
  'late_cash',
  'upi_unverified',
  'chain_broken',
  'clock_suspect',
  // OFF-06 (§8): a UPI payment above the per-transaction cap, a UPI payment
  // a manager marked not received (the balance is a receivable again), and
  // the §4.1 write-off of a re-priced bill the guest paid in full.
  'upi_over_offline_cap',
  'upi_disputed',
  'offline_price_adjustment',
  // OFF-07 (§9): the command named an approver the server could not accept
  // (not a manager at capture, not in the cited grant, or not allowed to
  // approve). The action is still applied; the owner is alerted.
  'offline_approval_refused',
  // ML-5: a line's item was shared with all locations after the capture.
  // The line is booked as captured (the old item, its price and tax);
  // its stock comes off the brand item's stock links.
  'item_shared',
] as const;
export type OfflineFlag = (typeof OFFLINE_FLAGS)[number];

/** Offline approval by a manager's own device PIN on the device (§9). */
export interface OfflineApproval {
  approverUserId: string;
  method: 'device_pin';
  /** ISO time the manager approved on the device. */
  at: string;
}

/**
 * Offline fields carried in `payload.offline` (§3.2). Validated only on the
 * sync path; the plain HTTP routes never accept them.
 */
export interface OfflineCommandFields {
  /** Client-minted UUIDv7 order id (`order.create`). */
  orderId?: string;
  /** Client-minted UUIDv7 line ids, one per submitted line (`order.create`, `order.addItems`). */
  lineIds?: string[];
  /** Client-minted UUIDv7 payment id (`payment.record`). */
  paymentId?: string;
  /**
   * ORD-3: client-minted UUIDv7 payment ids of an instant sale, one per
   * `settle.payments` entry, in order (`order.create` with `settle`).
   */
  paymentIds?: string[];
  /** `A1-0042` (§7.1). */
  localRef?: string;
  /** `A12`, the kitchen call label (§7.1). */
  callLabel?: string;
  /**
   * OFF-05a (§7.4): a random UUID (v4) minted at capture for `order.create`.
   * At sync the order's guest tracking token becomes
   * `tillTrackingToken(businessId, trackingToken)`, so the provisional bill
   * can print where the tax invoice will be (`/order/track/<derived>`).
   */
  trackingToken?: string;
  /** Per submitted line, the unit price (item + options) from `menuRevision` (§4.1). */
  capturedUnitPrices?: number[];
  /** The bill total the device showed (§4.1, till promotions re-price-and-flag). */
  capturedTotal?: number;
  /**
   * OFF-06 (`payment.record`): on the device this payment paid the bill in
   * full. A server bill re-priced up since is written off up to the
   * re-price (`offline_price_adjustment`, §4.1), never charged to the guest.
   */
  settles?: true;
  stockOverrideReason?: 'offline';
  /**
   * LAN-02 (`order.transfer`, `order.merge`): the device id of the outlet hub
   * that was authority when the till captured it. Transfers and merges are
   * offline only under a hub (§2.2): one writer saw every order.
   */
  hub?: string;
}

export interface OfflineCommandClock {
  /** Last server skew estimate, ms (server − device). */
  skewMs: number;
  /** The device clock high-water mark, ISO. */
  highWater: string;
}

export interface OfflineCommand {
  v: typeof OFFLINE_COMMAND_VERSION;
  /** UUIDv7 minted at capture; the idempotency key. */
  id: string;
  businessId: string;
  deviceId: string;
  /** Per device, monotonic from 1, never reused. */
  seq: number;
  /** SHA-256 hex of the previous command's signing input on this device; '' for seq 1. */
  prevHash: string;
  /** Who tapped it (unlocked with their device PIN). */
  actorUserId: string;
  /** Device time, ISO. */
  capturedAt: string;
  clock: OfflineCommandClock;
  /** The offline grant in force (`jti`), or `'online'`. */
  grantId: string;
  /** The menu revision the device priced from. */
  menuRevision: number;
  kind: OfflineCommandKind;
  /** Command ids that must be applied first. */
  dependsOn: string[];
  /** The route's DTO plus `offline` fields. */
  payload: Record<string, unknown>;
  approval?: OfflineApproval;
  /** Device-key signature over `offlineCommandSigningInput`, base64url. */
  sig: string;
}

/**
 * The exact text the device signs and the chain hashes: the canonical JSON
 * of the command without `sig`. Hash = SHA-256 of its UTF-8 bytes, hex.
 */
export function offlineCommandSigningInput(
  command: Omit<OfflineCommand, 'sig'> | OfflineCommand,
): string {
  const { sig: _sig, ...rest } = command as OfflineCommand;
  return canonicalJson(rest);
}

/** Item status order for KDS replays (§4.6): never regress. */
export const OFFLINE_ITEM_STATUS_RANK: Readonly<Record<string, number>> =
  Object.freeze({
    pending: 0,
    preparing: 1,
    ready: 2,
    served: 3,
  });

/** Order statuses a command may move an order to, in order (§3.2 `order.status`, monotonic). */
export const OFFLINE_ORDER_STATUS_RANK: Readonly<Record<string, number>> =
  Object.freeze({
    active: 0,
    preparing: 1,
    ready: 2,
    serving: 3,
    completed: 4,
    cancelled: 5,
  });

/** Local-only facts sent as `audit.event` (§3.2, §13.5). */
export const OFFLINE_AUDIT_EVENTS = [
  'reprint',
  'drawer_kick',
  'discard',
  'pin_lockout',
] as const;
export type OfflineAuditEvent = (typeof OFFLINE_AUDIT_EVENTS)[number];

/**
 * Payment methods a till may record offline (OFF-06, brief §8.1): cash, a
 * card on a standalone terminal (`verification: manual`, last 4 + approval
 * code), UPI on a static QR or soundbox (`verification: unverified`).
 * Integrated terminals, gateways, dynamic UPI, loyalty, coupons and gift
 * cards are online only.
 */
export const OFFLINE_SYNC_TENDERS = ['cash', 'card', 'upi'] as const;
export type OfflineSyncTender = (typeof OFFLINE_SYNC_TENDERS)[number];

/** The grant tender (`OfflineCaps.tenders`) each offline method needs. */
export const OFFLINE_TENDER_OF_METHOD: Readonly<
  Record<OfflineSyncTender, 'cash' | 'card_terminal' | 'upi_unverified'>
> = { cash: 'cash', card: 'card_terminal', upi: 'upi_unverified' };

/** `payments.verification` (OFF-06, brief §8.2). Null for every other payment. */
export const PAYMENT_VERIFICATIONS = ['manual', 'unverified', 'verified', 'disputed'] as const;
export type PaymentVerification = (typeof PAYMENT_VERIFICATIONS)[number];

/** Card details kept for an offline terminal payment: the last 4 and the approval code, never more. */
export const CARD_LAST4_PATTERN = /^\d{4}$/;
export const CARD_APPROVAL_CODE_PATTERN = /^[A-Za-z0-9]{4,12}$/;
/** A UPI reference typed at the till: the 12-digit UTR or its last 4. */
export const UPI_REFERENCE_PATTERN = /^(\d{4}|\d{12})$/;

/**
 * The offline tender rules a device checks before capture and the server
 * re-checks at replay (OFF-06, brief §8.1): the grant must list the tender,
 * a card needs its last 4 and approval code, a UPI reference must look like
 * one. Returns a reason, or null when the details are fine.
 */
export function offlineTenderDetailsError(p: {
  method: string;
  cardLast4?: string;
  approvalCode?: string;
  upiReference?: string;
}): string | null {
  if (!(OFFLINE_SYNC_TENDERS as readonly string[]).includes(p.method)) {
    return 'Only cash, a card on the terminal, or UPI can be recorded offline.';
  }
  if (p.method === 'card') {
    if (!p.cardLast4 || !CARD_LAST4_PATTERN.test(p.cardLast4)) return 'Type the last 4 digits of the card.';
    if (!p.approvalCode || !CARD_APPROVAL_CODE_PATTERN.test(p.approvalCode)) {
      return 'Type the approval code from the terminal slip.';
    }
  } else if (p.cardLast4 !== undefined || p.approvalCode !== undefined) {
    return 'Card details belong to a card payment.';
  }
  if (p.upiReference !== undefined) {
    if (p.method !== 'upi') return 'A UPI reference belongs to a UPI payment.';
    if (!UPI_REFERENCE_PATTERN.test(p.upiReference)) return 'Type the 12-digit UTR or its last 4 digits.';
  }
  return null;
}

/**
 * Where an offline payment stands against the grant's caps (brief §8.1,
 * D13): `periodLeft` of `limits.cashPerPeriod` (cash + card + UPI per
 * device per offline period) and, for UPI, `limits.upiPerTxn` per payment.
 * Over a cap a MANAGER on the device may take it (their grant lists
 * `approveOffline`); otherwise it needs an offline approval (OFF-07).
 */
export function offlineTenderCapCheck(p: {
  method: string;
  amount: number;
  usedThisPeriod: number;
  limits: { cashPerPeriod: number; upiPerTxn: number };
}): { overPeriod: boolean; overUpiTxn: boolean } {
  const eps = 0.005;
  return {
    overPeriod: p.usedThisPeriod + p.amount > p.limits.cashPerPeriod + eps,
    overUpiTxn: p.method === 'upi' && p.amount > p.limits.upiPerTxn + eps,
  };
}

/**
 * CQ-3: the till's warning for cash taken offline. Offline cash is never
 * refused (the money is in the cashier's hand); at sync the API puts it in
 * the drawer session open when it was taken, and with none it lands in no
 * drawer (`recordOfflineCash` → `none`, flagged `late_cash`, answered
 * `CASH_NOT_IN_DRAWER`). When the business requires a drawer (the grant's
 * `cashDrawerRequired`) and the till last saw no drawer open, it says so
 * before the cash is taken. Null when there is nothing to say: not cash,
 * drawers optional, a drawer open, or the drawer state unknown (never seen
 * online since this screen opened: a guess would only teach staff to
 * ignore the warning).
 */
export function offlineCashDrawerWarning(p: {
  method: string;
  cashDrawerRequired: boolean;
  /** The drawer state the till last read online; null = unknown. */
  drawerOpen: boolean | null;
}): 'CASH_NOT_IN_DRAWER' | null {
  if (p.method !== 'cash' || !p.cashDrawerRequired) return null;
  return p.drawerOpen === false ? 'CASH_NOT_IN_DRAWER' : null;
}

// ── Shape check ─────────────────────────────────────────────────────────

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A random (version 4, RFC variant) UUID: 122 random bits, nothing readable. */
export function isUuidV4(v: unknown): v is string {
  return typeof v === 'string' && UUID_V4_RE.test(v);
}

/**
 * OFF-05a: the guest tracking token a till order is stored and looked up by,
 * derived from the business and the random v4 token the device minted
 * (`offline.trackingToken`): SHA-256(`luna-till-track-v1:<businessId>:<raw>`)
 * shaped as a UUID (version 8). The server stores only this value, so a
 * device of another business that copies a printed token gets a different
 * stored token: it can neither claim nor block this business's link. The
 * device computes the same value to print the link.
 */
export async function tillTrackingToken(businessId: string, rawToken: string): Promise<string> {
  const g = globalThis as {
    crypto?: { subtle?: { digest(alg: string, data: Uint8Array): Promise<ArrayBuffer> } };
    TextEncoder?: new () => { encode(s: string): Uint8Array };
  };
  const subtle = g.crypto?.subtle;
  if (!subtle || !g.TextEncoder) throw new Error('WebCrypto is not available');
  const data = new g.TextEncoder().encode(`luna-till-track-v1:${businessId}:${rawToken.toLowerCase()}`);
  const b = new Uint8Array(await subtle.digest('SHA-256', data)).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80; // version 8 (custom)
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isIso = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

export type OfflineCommandShapeError =
  | 'not_an_object'
  | 'version'
  | 'id'
  | 'business'
  | 'device'
  | 'seq'
  | 'prev_hash'
  | 'actor'
  | 'captured_at'
  | 'clock'
  | 'grant'
  | 'menu_revision'
  | 'kind'
  | 'depends_on'
  | 'payload'
  | 'approval'
  | 'signature';

/**
 * Check a command's envelope (not the payload, which the server validates
 * against the route's DTO). Returns the first problem, or null.
 */
export function offlineCommandShapeError(
  raw: unknown,
): OfflineCommandShapeError | null {
  if (!isObj(raw)) return 'not_an_object';
  const c = raw;
  if (c.v !== OFFLINE_COMMAND_VERSION) return 'version';
  if (!isUuid(c.id)) return 'id';
  if (
    typeof c.businessId !== 'string' ||
    c.businessId.length === 0 ||
    c.businessId.length > 64
  ) {
    return 'business';
  }
  if (
    typeof c.deviceId !== 'string' ||
    c.deviceId.length === 0 ||
    c.deviceId.length > 64
  ) {
    return 'device';
  }
  if (typeof c.seq !== 'number' || !Number.isSafeInteger(c.seq) || c.seq < 1)
    return 'seq';
  if (
    typeof c.prevHash !== 'string' ||
    (c.prevHash !== '' && !HEX64_RE.test(c.prevHash))
  ) {
    return 'prev_hash';
  }
  if (c.seq === 1 && c.prevHash !== '') return 'prev_hash';
  if (
    typeof c.actorUserId !== 'string' ||
    c.actorUserId.length === 0 ||
    c.actorUserId.length > 64
  ) {
    return 'actor';
  }
  if (!isIso(c.capturedAt)) return 'captured_at';
  if (
    !isObj(c.clock) ||
    typeof c.clock.skewMs !== 'number' ||
    !Number.isFinite(c.clock.skewMs) ||
    !isIso(c.clock.highWater)
  ) {
    return 'clock';
  }
  if (
    typeof c.grantId !== 'string' ||
    c.grantId.length === 0 ||
    c.grantId.length > 64
  )
    return 'grant';
  if (
    typeof c.menuRevision !== 'number' ||
    !Number.isSafeInteger(c.menuRevision) ||
    c.menuRevision < 0
  ) {
    return 'menu_revision';
  }
  if (!isOfflineCommandKind(c.kind)) return 'kind';
  if (
    !Array.isArray(c.dependsOn) ||
    c.dependsOn.length > OFFLINE_SYNC_LIMITS.maxDependsOn ||
    !c.dependsOn.every(isUuid) ||
    c.dependsOn.includes(c.id)
  ) {
    return 'depends_on';
  }
  if (!isObj(c.payload)) return 'payload';
  if (c.approval !== undefined) {
    const a = c.approval;
    if (
      !isObj(a) ||
      typeof a.approverUserId !== 'string' ||
      a.approverUserId.length === 0 ||
      a.approverUserId.length > 64 ||
      a.method !== 'device_pin' ||
      !isIso(a.at)
    ) {
      return 'approval';
    }
  }
  if (
    typeof c.sig !== 'string' ||
    c.sig.length === 0 ||
    c.sig.length > 200 ||
    !B64URL_RE.test(c.sig)
  ) {
    return 'signature';
  }
  return null;
}

/**
 * The `payload.offline` fields, shape-checked; null when present but
 * malformed. Absent = `{}`.
 */
export function offlineFieldsOf(
  payload: Record<string, unknown>,
): OfflineCommandFields | null {
  const raw = payload.offline;
  if (raw === undefined) return {};
  if (!isObj(raw)) return null;
  const out: OfflineCommandFields = {};
  const allowed = new Set([
    'orderId',
    'lineIds',
    'paymentId',
    'paymentIds',
    'localRef',
    'callLabel',
    'trackingToken',
    'capturedUnitPrices',
    'capturedTotal',
    'stockOverrideReason',
    'settles',
    'hub',
  ]);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) return null;
  if (raw.orderId !== undefined) {
    if (!isUuid(raw.orderId)) return null;
    out.orderId = raw.orderId.toLowerCase();
  }
  if (raw.paymentId !== undefined) {
    if (!isUuid(raw.paymentId)) return null;
    out.paymentId = raw.paymentId.toLowerCase();
  }
  if (raw.paymentIds !== undefined) {
    if (
      !Array.isArray(raw.paymentIds) ||
      raw.paymentIds.length === 0 ||
      raw.paymentIds.length > INSTANT_SALE_MAX_TENDERS ||
      !raw.paymentIds.every(isUuid)
    )
      return null;
    const ids = (raw.paymentIds as string[]).map((s) => s.toLowerCase());
    if (new Set(ids).size !== ids.length) return null;
    out.paymentIds = ids;
  }
  if (raw.lineIds !== undefined) {
    if (
      !Array.isArray(raw.lineIds) ||
      raw.lineIds.length > 200 ||
      !raw.lineIds.every(isUuid)
    )
      return null;
    const ids = (raw.lineIds as string[]).map((s) => s.toLowerCase());
    if (new Set(ids).size !== ids.length) return null;
    out.lineIds = ids;
  }
  if (raw.localRef !== undefined) {
    if (
      typeof raw.localRef !== 'string' ||
      !/^[A-Z0-9]{1,4}-\d{1,6}$/.test(raw.localRef)
    )
      return null;
    out.localRef = raw.localRef;
  }
  if (raw.callLabel !== undefined) {
    if (
      typeof raw.callLabel !== 'string' ||
      !/^[A-Z]{1,2}\d{1,4}$/.test(raw.callLabel)
    )
      return null;
    out.callLabel = raw.callLabel;
  }
  if (raw.trackingToken !== undefined) {
    // Random only (v4): a v7 or hand-picked value would make a guessable link.
    if (!isUuidV4(raw.trackingToken)) return null;
    out.trackingToken = raw.trackingToken.toLowerCase();
  }
  if (raw.capturedUnitPrices !== undefined) {
    if (
      !Array.isArray(raw.capturedUnitPrices) ||
      raw.capturedUnitPrices.length > 200 ||
      !raw.capturedUnitPrices.every(
        (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0,
      )
    ) {
      return null;
    }
    out.capturedUnitPrices = raw.capturedUnitPrices as number[];
  }
  if (raw.capturedTotal !== undefined) {
    if (
      typeof raw.capturedTotal !== 'number' ||
      !Number.isFinite(raw.capturedTotal) ||
      raw.capturedTotal < 0
    ) {
      return null;
    }
    out.capturedTotal = raw.capturedTotal;
  }
  if (raw.settles !== undefined) {
    if (raw.settles !== true) return null;
    out.settles = true;
  }
  if (raw.stockOverrideReason !== undefined) {
    if (raw.stockOverrideReason !== 'offline') return null;
    out.stockOverrideReason = 'offline';
  }
  if (raw.hub !== undefined) {
    if (typeof raw.hub !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(raw.hub)) return null;
    out.hub = raw.hub;
  }
  return out;
}

/** The unit price a device captures for a line: item price + its options' prices. */
export function capturedUnitPriceOf(line: {
  basePrice: number;
  modifierUnitPrice: number;
}): number {
  return Math.round((line.basePrice + line.modifierUnitPrice) * 100) / 100;
}

/** True when two money amounts agree to the paisa (§4.1 ε ₹0.01). */
export function sameMoney(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.0051;
}
