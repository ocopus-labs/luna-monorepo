import {
  OFFLINE_AUDIT_EVENTS,
  OFFLINE_COMMAND_VERSION,
  OFFLINE_ONLINE_GRANT,
  OFFLINE_SYNC_LIMITS,
  OFFLINE_SYNC_TENDERS,
  ON_ACCOUNT_TENDER,
  storedValueOfflineRefusal,
  OFFLINE_TENDER_OF_METHOD,
  INSTANT_SALE_MAX_TENDERS,
  ORDER_ITEM_CANCEL_REASONS,
  EINVOICE_OFFLINE_POLICY,
  settlesAtCreate,
  applyCommand,
  canonicalJson,
  einvoiceOfflineStage,
  isB2bServerOrder,
  capturedUnitPrices,
  commandLineIds,
  localOrderClosed,
  localOrderFromServer,
  offlineCommandShapeError,
  offlineCommandSigningInput,
  offlineFieldsOf,
  offlineTenderDetailsError,
  priceLocalLines,
  rebaseOrder,
  type LocalOrder,
  type OfflineApproval,
  type OfflineCommand,
  type OfflineCommandFields,
  type OfflineCommandKind,
  type OfflineFlag,
  type OfflineSyncTender,
  type ReducerContext,
  type SubmittedLine,
} from '@ocopus/domain/browser';
import type { BridgeStep } from '../local/native-sql';
import type { DeviceKey } from '../native/stores';
import { commandHash, uuidv4, uuidv7 } from './ids';
import {
  outboxSteps,
  type OrdersLocalRecord,
  type OutboxReviewRow,
  type OutboxRowWithResult,
  type OutboxStatus,
  type OutboxStore,
} from './store';

/**
 * The outbox (OFF-03b, offline-write-brief §3): the one write path of a
 * shared native device, online and offline alike (§3.8, default 7).
 *
 * `capture(input)` turns one user action into one {@link OfflineCommand}:
 * it mints the client ids (W2), prices the lines from the cached menu with
 * the server's own pricing (only to fill `capturedUnitPrices` /
 * `capturedTotal`, which the server compares, never trusts), computes the
 * causal `dependsOn`, takes the next device `seq` and chains `prevHash`,
 * signs the canonical bytes with the device key (Windows CNG / Android
 * Keystore, through the existing device bridge) and, in **one** native
 * transaction, stores the canonical bytes, bumps `device_seq` and writes the
 * order's local projection. Nothing lives only in JS memory: a process killed
 * right after `capture` resolves loses nothing, and one killed before it
 * resolves stored nothing.
 *
 * The stored bytes are what the replayer sends, byte for byte, forever: a
 * payload is never rebuilt (§3.7: `IDEMPOTENCY_KEY_REUSED` would mean a bug).
 *
 * The browser/PWA never constructs an outbox (W11, decision A2): it needs a
 * native store bridge and a device key.
 */

export type CaptureErrorCode =
  /** A field the sync path doesn't take, or a malformed value. */
  | 'OUTBOX_PAYLOAD_INVALID'
  /** Customers, coupons, points, delivery, app orders: online only (§2.2). */
  | 'OUTBOX_UNSUPPORTED'
  /** A line the cached menu doesn't have (the device can't price it). */
  | 'OUTBOX_ITEM_NOT_ON_MENU'
  /** Not a tender this person may take offline (cash, card terminal, UPI: OFF-06). */
  | 'OUTBOX_TENDER_UNAVAILABLE'
  /**
   * RX-31: on account (and receipts against an account) need the server: the
   * credit limit is checked under the customer's lock. Never captured, even
   * with an online grant.
   */
  | 'OUTBOX_ON_ACCOUNT_UNAVAILABLE'
  /**
   * RX-48: store credit and gift vouchers are held by the server: a
   * `store_credit` or `gift_voucher` tender is never captured, even with an
   * online grant.
   */
  | 'OUTBOX_STORED_VALUE_UNAVAILABLE'
  /** The command would exceed the per-command size limit. */
  | 'OUTBOX_TOO_LARGE'
  /** The device has no key or id (not paired). */
  | 'OUTBOX_NO_DEVICE'
  /** The actor isn't allowed to take orders under the grant cited. */
  | 'OUTBOX_NOT_ALLOWED'
  /**
   * TAX-3: offline, a B2B sale has waited unsynced for 20+ days: B2B orders
   * take no new sale commands until it syncs (the e-invoice portal's 30 days).
   */
  | 'OUTBOX_B2B_SYNC_OVERDUE';

export class OutboxCaptureError extends Error {
  constructor(
    readonly code: CaptureErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OutboxCaptureError';
  }
}

// ── Capture inputs (the route DTOs the sync path accepts, OFF-03a §3.10) ─

export interface CaptureLine {
  menuItemId: string;
  quantity: number;
  modifiers?: SubmittedLine['modifiers'];
  /** CAT-9: the variant sold (a variant item is sold only by variant). */
  variantId?: string;
  /** RX-20: the line's own discount (`order.create` only). */
  discount?: { type: 'percentage' | 'fixed'; value: number };
  /** RX-20: who sold the line, a user id (`order.create` only). */
  soldBy?: string;
}

/**
 * ORD-3: one payment of an offline instant sale (`order.create` with
 * `settle`): the OFF-06 tenders, as `payment.record` carries them.
 */
export interface CaptureSaleTender {
  /** `cash`, `card` (standalone terminal) or `upi` (static QR) offline. */
  method: string;
  amount: number;
  cashReceived?: number;
  tipAmount?: number;
  cardLast4?: string;
  approvalCode?: string;
  upiReference?: string;
}

export interface CaptureCreatePayload {
  orderType: 'dine_in' | 'takeaway' | 'counter' | (string & {});
  tableId?: string;
  tableNumber?: string;
  items: CaptureLine[];
  discount?: { type: 'percentage' | 'fixed'; value: number; reason?: string };
  /** RX-20: the sale's salesperson (a team member's user id). */
  salesStaffId?: string;
  priority?: string;
  estimatedMinutes?: number;
  /**
   * ORD-3: a counter sale paid as it is rung up: the payments ride the
   * create (one command, applied with it in one transaction at sync). The
   * outbox mints one payment id per tender (`offline.paymentIds`). Counter
   * orders only, and counter orders only this way.
   */
  settle?: { payments: CaptureSaleTender[] };
}

export type CapturePayload =
  | { kind: 'order.create'; payload: CaptureCreatePayload }
  | { kind: 'order.addItems'; payload: { orderId: string; items: CaptureLine[] } }
  | {
      kind: 'order.kot';
      payload: { orderId: string; reprint?: boolean; printedAt?: string; lineIds?: string[] };
    }
  | {
      kind: 'order.voidItem';
      payload: {
        orderId: string;
        itemId: string;
        reason: string;
        note?: string;
        /** CQ-8: cancel only this many (with `cancelledLineId`, the part's new line id). */
        quantity?: number;
        cancelledLineId?: string;
      };
    }
  | {
      kind: 'order.discount';
      payload: {
        orderId: string;
        type: 'percentage' | 'fixed';
        value: number;
        reason?: string;
        code?: string;
      };
    }
  | {
      kind: 'order.status';
      payload: {
        orderId: string;
        status: 'preparing' | 'ready' | 'serving' | 'completed' | 'cancelled';
        reason?: string;
        /** QA P0-1: close with money due, on purpose (needs a manager or their device-PIN approval). */
        closeUnpaid?: boolean;
      };
    }
  | {
      kind: 'kds.itemStatus';
      payload: { orderId: string; itemIds: string[]; status: 'preparing' | 'ready' | 'served' };
    }
  | {
      kind: 'payment.record';
      payload: {
        orderId: string;
        amount: number;
        /** `cash`, `card` (standalone terminal) or `upi` (static QR) offline (OFF-06). */
        method: string;
        cashReceived?: number;
        tipAmount?: number;
        /** A card on the terminal: the last 4 digits and the slip's approval code. */
        cardLast4?: string;
        approvalCode?: string;
        /** UPI: the 12-digit UTR or its last 4, when typed. */
        upiReference?: string;
        /**
         * The device's bill is paid in full by this payment: a server bill
         * re-priced up since is written off up to the re-price (§4.1). Moved
         * into `offline.settles`; never part of the route payload.
         */
        settles?: boolean;
      };
    }
  | {
      kind: 'audit.event';
      payload: {
        event: (typeof OFFLINE_AUDIT_EVENTS)[number];
        orderId?: string;
        reason?: string;
        count?: number;
      };
    }
  /**
   * LAN-02: only while the outlet hub is authority (one writer sees every
   * order). `hub` = the hub's device id; moved into `offline.hub`.
   */
  | {
      kind: 'order.transfer';
      payload: { orderId: string; targetTableId: string; targetTableNumber?: string; hub: string };
    }
  | { kind: 'order.merge'; payload: { orderId: string; sourceOrderId: string; hub: string } };

export type CaptureInput = CapturePayload & {
  /** Who tapped it (the person unlocked with their device PIN, or signed in). */
  readonly actorUserId: string;
  /** The grant in force (`gate.grantId`), or `'online'` when captured online. */
  readonly grantId: string;
  /** A manager's device-PIN approval (§9, OFF-07). */
  readonly approval?: OfflineApproval;
};

export interface CaptureResult {
  readonly commandId: string;
  readonly seq: number;
  readonly orderId: string | null;
  /** Line ids minted for a create or round, in item order. */
  readonly lineIds: readonly string[];
  readonly paymentId?: string;
  /** The order as the device now shows it (an estimate until the server answers). */
  readonly order: LocalOrder | null;
}

// ── Projection rows ──────────────────────────────────────────────────────

/** What the last synced commands of an order told the device (§3.7). */
export interface SyncedSummary {
  orderNumber?: string;
  dailyNumber?: number;
  invoiceNumber?: string;
  /** The server's figures after the last synced command. */
  server?: { total: number; balanceDue: number; paymentStatus: string; status: string };
  flags: OfflineFlag[];
  /**
   * The balance may count a payment twice or miss one (a server copy without
   * its payment list, with this device's payments not yet confirmed): the
   * till shows "checking payment" instead of a balance to collect.
   */
  moneyUncertain?: boolean;
}

/** One `orders_local` row as the screens read it. */
export interface LocalOrderView {
  readonly order: LocalOrder;
  /** Unsynced commands (pending or stuck) on it: "Not sent" until 0. */
  readonly pendingCount: number;
  readonly summary: SyncedSummary;
  /** A full server copy has been applied (the row is no longer purely local). */
  readonly hasServerCopy: boolean;
  /**
   * OFF-04b: what the last full server copy held (money recorded, payment
   * status), so a screen adding this device's unsent work onto saved server
   * figures counts only what the server doesn't know yet. Null without one.
   */
  readonly serverCopy?: { readonly amountPaid: number; readonly paymentStatus: string } | null;
}

interface LocalWrapper {
  v: 1;
  order: LocalOrder;
  summary: SyncedSummary;
}
interface ServerWrapper {
  receivedAt: number;
  order: LocalOrder;
  /**
   * TAX-3: the server copy marks a B2B e-invoice order (`einvoiceStatus`
   * pending/failed, stamped by the server job, or `b2b: true`). No PII.
   */
  b2b?: boolean;
}

/** What the replayer stores as a row's result. */
export interface StoredResult {
  outcome: string;
  at: number;
  code?: string;
  message?: string;
  refs?: Record<string, unknown>;
  server?: SyncedSummary['server'];
  flags?: OfflineFlag[];
}

function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function parseStoredResult(text: string | null): StoredResult | null {
  return parseJson<StoredResult>(text);
}

/** The command a row stores (its canonical JSON). */
export function rowCommand(row: { canonical: string }): OfflineCommand {
  return JSON.parse(row.canonical) as OfflineCommand;
}

function viewOf(rec: OrdersLocalRecord): LocalOrderView | null {
  const local = parseJson<LocalWrapper>(rec.local);
  if (!local?.order) return null;
  const server = rec.server !== null ? parseJson<ServerWrapper>(rec.server) : null;
  return {
    order: local.order,
    pendingCount: rec.pendingCount,
    summary: local.summary ?? { flags: [] },
    hasServerCopy: rec.server !== null,
    serverCopy: server?.order
      ? {
          amountPaid: Number(server.order.amountPaid) || 0,
          paymentStatus: String(server.order.paymentStatus ?? ''),
        }
      : null,
  };
}

// ── Validation (allow-lists mirroring the sync DTOs) ─────────────────────

const KEYS: Record<OfflineCommandKind, readonly string[]> = {
  'order.create': [
    'orderType',
    'tableId',
    'tableNumber',
    'items',
    'discount',
    'salesStaffId',
    'priority',
    'estimatedMinutes',
    'settle',
  ],
  'order.addItems': ['orderId', 'items'],
  'order.kot': ['orderId', 'reprint', 'printedAt', 'lineIds'],
  'order.voidItem': ['orderId', 'itemId', 'reason', 'note', 'quantity', 'cancelledLineId'],
  'order.discount': ['orderId', 'type', 'value', 'reason', 'code'],
  'order.status': ['orderId', 'status', 'reason', 'closeUnpaid'],
  'kds.itemStatus': ['orderId', 'itemIds', 'status'],
  'payment.record': [
    'orderId',
    'amount',
    'method',
    'cashReceived',
    'tipAmount',
    'cardLast4',
    'approvalCode',
    'upiReference',
    'settles',
  ],
  'audit.event': ['event', 'orderId', 'reason', 'count'],
  'order.transfer': ['orderId', 'targetTableId', 'targetTableNumber', 'hub'],
  'order.merge': ['orderId', 'sourceOrderId', 'hub'],
};
const LINE_KEYS = ['menuItemId', 'quantity', 'modifiers', 'variantId', 'discount', 'soldBy'];
const LINE_DISCOUNT_KEYS = ['type', 'value'];
const SETTLE_KEYS = ['payments'];
const TENDER_KEYS = [
  'method',
  'amount',
  'cashReceived',
  'tipAmount',
  'cardLast4',
  'approvalCode',
  'upiReference',
];
const DISCOUNT_KEYS = ['type', 'value', 'reason'];
const MODIFIER_KEYS = [
  'size',
  'spiceLevel',
  'addOns',
  'preparation',
  'removals',
  'specialInstructions',
];
const OPTION_KEYS = ['id', 'name', 'price'];
/**
 * Order types a till may take offline (delivery and online orders are online
 * only). ORD-3: `counter` only as an instant sale (with `settle`).
 */
const OFFLINE_ORDER_TYPES = ['dine_in', 'takeaway', 'counter'];
/** Online-only on the sync path (§2.2): refused before anything is stored, at any depth. */
const UNSUPPORTED_KEYS = [
  'customerId',
  'customerInfo',
  'customerPhone',
  'customerEmail',
  'customerName',
  'deliveryAddress',
  'deliveryLocation',
  'trackingToken',
  'couponCode',
  'loyaltyRedemption',
  'channel',
  'orderSource',
  'externalOrderId',
  'managerApprovalToken',
];
/** Free text a staff member types: short, and never a guest's phone or email (§13.1). */
const TEXT_LIMITS = {
  reason: 120,
  note: 200,
  code: 50,
  specialInstructions: 200,
  short: 32,
} as const;
const PHONE_LIKE = /\+?\d[\d\s-]{8,}\d/;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

function invalid(message: string): never {
  throw new OutboxCaptureError('OUTBOX_PAYLOAD_INVALID', message);
}

const isMoney = (v: unknown, min: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && Math.round(v * 100) / 100 === v;

function onlyKeys(obj: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) invalid(`Bad ${what}.`);
  for (const key of Object.keys(obj)) {
    if (UNSUPPORTED_KEYS.includes(key)) {
      throw new OutboxCaptureError('OUTBOX_UNSUPPORTED', 'Customer details are online only.');
    }
    if (!keys.includes(key)) invalid(`"${key}" can't be sent in ${what}.`);
  }
  return obj as Record<string, unknown>;
}

/** Optional free text: a string within its limit, with no contact details in it. */
function text(v: unknown, max: number, what: string, required = false): void {
  if (v === undefined || v === null) {
    if (required) invalid(`${what} is required.`);
    return;
  }
  if (typeof v !== 'string' || (required && !v.trim())) invalid(`Bad ${what}.`);
  if (v.length > max) invalid(`${what} is too long (at most ${max} characters).`);
  if (PHONE_LIKE.test(v) || EMAIL_LIKE.test(v)) {
    invalid(`Don't put a guest's phone number or email in ${what}.`);
  }
}

function checkModifiers(m: unknown): void {
  if (m === undefined || m === null) return;
  const mods = onlyKeys(m, MODIFIER_KEYS, 'modifiers');
  for (const k of ['size', 'spiceLevel'] as const) {
    if (mods[k] !== undefined && mods[k] !== null) onlyKeys(mods[k], OPTION_KEYS, `modifiers.${k}`);
  }
  if (mods.addOns !== undefined && mods.addOns !== null) {
    if (!Array.isArray(mods.addOns) || mods.addOns.length > 50) invalid('Bad add-ons.');
    for (const a of mods.addOns) onlyKeys(a, OPTION_KEYS, 'an add-on');
  }
  for (const k of ['preparation', 'removals'] as const) {
    const list = mods[k];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list) || list.length > 50) invalid(`Bad ${k}.`);
    for (const x of list) text(x, 60, k);
  }
  text(mods.specialInstructions, TEXT_LIMITS.specialInstructions, 'special instructions');
}

/**
 * RX-48: stored value never rides a captured command, offline or with the
 * online grant (checked before the payload's keys, so the answer is clear).
 */
function storedValueOf(p: unknown): void {
  const method = p && typeof p === 'object' ? (p as { method?: unknown }).method : undefined;
  const refusal = storedValueOfflineRefusal(typeof method === 'string' ? method : null);
  if (refusal) {
    throw new OutboxCaptureError(
      'OUTBOX_STORED_VALUE_UNAVAILABLE',
      refusal === 'WALLET_OFFLINE_NOT_ALLOWED'
        ? 'Store credit needs a connection. Take another payment, or try again once you’re online.'
        : 'Gift vouchers need a connection. Take another payment, or try again once you’re online.',
    );
  }
}

function checkPayload(input: CaptureInput): void {
  const payload = input.payload as Record<string, unknown>;
  if (!payload || typeof payload !== 'object') invalid('Missing payload.');
  if (input.kind === 'payment.record') storedValueOf(payload);
  for (const key of UNSUPPORTED_KEYS) {
    if (key in payload) {
      throw new OutboxCaptureError(
        'OUTBOX_UNSUPPORTED',
        'Customers, coupons, points, delivery and app orders are online only.',
      );
    }
  }
  const allowed = new Set(KEYS[input.kind]);
  if (!allowed.size) invalid('Unknown command kind.');
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) invalid(`"${key}" can't be sent on this path.`);
  }
  if ('orderId' in payload && payload.orderId !== undefined) {
    if (typeof payload.orderId !== 'string' || payload.orderId.length > 64) invalid('Bad orderId.');
  }
  const lines = (items: unknown, round = false) => {
    if (!Array.isArray(items) || items.length === 0 || items.length > 200) invalid('1–200 items.');
    for (const raw of items) {
      const line = onlyKeys(raw, LINE_KEYS, 'a line');
      if (typeof line.menuItemId !== 'string' || !line.menuItemId || line.menuItemId.length > 64) {
        invalid('Line needs a menuItemId.');
      }
      if (
        !Number.isInteger(line.quantity) ||
        (line.quantity as number) < 1 ||
        (line.quantity as number) > 999
      ) {
        invalid('Bad quantity.');
      }
      checkModifiers(line.modifiers);
      if (
        line.variantId !== undefined &&
        (typeof line.variantId !== 'string' || !line.variantId || line.variantId.length > 64)
      ) {
        invalid('Bad variantId.');
      }
      // RX-20: given when the sale is rung up, never on a round.
      if (round && (line.discount !== undefined || line.soldBy !== undefined)) {
        invalid('A later round can’t carry a line discount or a salesperson.');
      }
      if (line.discount !== undefined) {
        const d = onlyKeys(line.discount, LINE_DISCOUNT_KEYS, 'the line discount');
        discount(d.type, d.value);
      }
      if (
        line.soldBy !== undefined &&
        (typeof line.soldBy !== 'string' || !line.soldBy || line.soldBy.length > 64)
      ) {
        invalid('Bad soldBy.');
      }
    }
  };
  /** One tender of a payment or an instant sale (OFF-06 rules offline). */
  const tenderOf = (p: Record<string, unknown>) => {
    storedValueOf(p);
    if (!isMoney(p.amount, 0.01)) invalid('Bad amount.');
    if (p.cashReceived !== undefined && !isMoney(p.cashReceived, 0)) invalid('Bad cash received.');
    if (p.tipAmount !== undefined && !isMoney(p.tipAmount, 0)) invalid('Bad tip.');
    if (typeof p.method !== 'string' || !p.method || p.method.length > 32) invalid('Bad method.');
    if (
      p.method === 'cash' &&
      p.cashReceived !== undefined &&
      (p.cashReceived as number) < (p.amount as number)
    ) {
      invalid('Cash received is less than the amount.');
    }
    if (p.method === ON_ACCOUNT_TENDER) {
      throw new OutboxCaptureError(
        'OUTBOX_ON_ACCOUNT_UNAVAILABLE',
        'Putting a bill on account needs a connection. Take another payment, or try again once you’re online.',
      );
    }
    if (input.grantId !== OFFLINE_ONLINE_GRANT) {
      if (!(OFFLINE_SYNC_TENDERS as readonly string[]).includes(p.method)) {
        throw new OutboxCaptureError(
          'OUTBOX_TENDER_UNAVAILABLE',
          'Only cash, a card on the terminal, or UPI can be recorded offline.',
        );
      }
      // Never card data beyond the last 4 (OFF-06, §8.1).
      const detailsError = offlineTenderDetailsError(
        p as Parameters<typeof offlineTenderDetailsError>[0],
      );
      if (detailsError) invalid(detailsError);
    } else if (
      p.cardLast4 !== undefined ||
      p.approvalCode !== undefined ||
      p.upiReference !== undefined
    ) {
      invalid('Terminal and UPI details are for offline payments.');
    }
  };
  const discount = (type: unknown, value: unknown) => {
    if (type !== 'percentage' && type !== 'fixed') invalid('Bad discount type.');
    if (!isMoney(value, 0) || (type === 'percentage' && (value as number) > 100)) {
      invalid('Bad discount value.');
    }
  };
  switch (input.kind) {
    case 'order.create': {
      const p = input.payload;
      if (!OFFLINE_ORDER_TYPES.includes(p.orderType)) {
        throw new OutboxCaptureError(
          'OUTBOX_UNSUPPORTED',
          'Only dine-in, takeaway and paid counter sales go through here.',
        );
      }
      // ORD-3: a counter sale is captured with its payments, and only a
      // counter sale carries them (the server refuses `settle` elsewhere).
      if ((p.orderType === 'counter') !== (p.settle !== undefined)) {
        throw new OutboxCaptureError(
          'OUTBOX_UNSUPPORTED',
          p.settle === undefined
            ? 'A counter sale is captured with its payment.'
            : 'Only a counter sale is paid as it is rung up.',
        );
      }
      if (p.settle !== undefined) {
        if (!settlesAtCreate(p.orderType)) invalid('Only a counter sale carries payments.');
        const settle = onlyKeys(p.settle, SETTLE_KEYS, 'the sale');
        if (!Array.isArray(settle.payments) || settle.payments.length > INSTANT_SALE_MAX_TENDERS) {
          invalid(
            `At most ${INSTANT_SALE_MAX_TENDERS} payments (none only for a sale with nothing to pay).`,
          );
        }
        for (const t of settle.payments as unknown[]) {
          storedValueOf(t);
          tenderOf(onlyKeys(t, TENDER_KEYS, 'a payment'));
        }
      }
      text(p.tableNumber, TEXT_LIMITS.short, 'the table number');
      if (p.tableId !== undefined && (typeof p.tableId !== 'string' || p.tableId.length > 64))
        invalid('Bad tableId.');
      text(p.priority, TEXT_LIMITS.short, 'the priority');
      if (
        p.estimatedMinutes !== undefined &&
        (!Number.isInteger(p.estimatedMinutes) ||
          p.estimatedMinutes < 0 ||
          p.estimatedMinutes > 1440)
      ) {
        invalid('Bad estimatedMinutes.');
      }
      lines(p.items);
      if (
        p.salesStaffId !== undefined &&
        (typeof p.salesStaffId !== 'string' || !p.salesStaffId || p.salesStaffId.length > 64)
      ) {
        invalid('Bad salesStaffId.');
      }
      if (p.discount !== undefined) {
        const d = onlyKeys(p.discount, DISCOUNT_KEYS, 'the discount');
        discount(d.type, d.value);
        text(d.reason, TEXT_LIMITS.reason, 'the discount reason');
      }
      break;
    }
    case 'order.addItems':
      lines(input.payload.items, true);
      break;
    case 'order.voidItem':
      // The route's `CancelItemDto.reason` is an enum (OFF-04: a free-text
      // reason was stored here and refused at sync as OFFLINE_COMMAND_INVALID).
      if (!(ORDER_ITEM_CANCEL_REASONS as readonly unknown[]).includes(input.payload.reason)) {
        invalid(`The void reason must be one of: ${ORDER_ITEM_CANCEL_REASONS.join(', ')}.`);
      }
      text(input.payload.note, TEXT_LIMITS.note, 'the void note');
      if (typeof input.payload.itemId !== 'string' || input.payload.itemId.length > 64)
        invalid('Bad itemId.');
      break;
    case 'order.discount':
      discount(input.payload.type, input.payload.value);
      text(input.payload.reason, TEXT_LIMITS.reason, 'the discount reason');
      text(input.payload.code, TEXT_LIMITS.code, 'the discount code');
      break;
    case 'order.status':
      text(input.payload.reason, TEXT_LIMITS.reason, 'the reason');
      break;
    case 'kds.itemStatus':
      if (
        !Array.isArray(input.payload.itemIds) ||
        input.payload.itemIds.length === 0 ||
        input.payload.itemIds.length > 200
      ) {
        invalid('No items.');
      }
      break;
    case 'payment.record': {
      const p = input.payload;
      if (p.settles !== undefined && typeof p.settles !== 'boolean') invalid('Bad settles.');
      tenderOf(p as unknown as Record<string, unknown>);
      break;
    }
    case 'audit.event':
      if (!(OFFLINE_AUDIT_EVENTS as readonly string[]).includes(input.payload.event)) {
        invalid('Unknown audit event.');
      }
      text(input.payload.reason, 60, 'the reason');
      break;
    case 'order.transfer':
    case 'order.merge': {
      const p = input.payload as Record<string, unknown>;
      if (typeof p.hub !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(p.hub)) {
        throw new OutboxCaptureError(
          'OUTBOX_UNSUPPORTED',
          'Moving or merging orders offline needs the kitchen hub.',
        );
      }
      if (input.kind === 'order.transfer') {
        if (typeof p.targetTableId !== 'string' || !p.targetTableId || p.targetTableId.length > 64)
          invalid('Bad targetTableId.');
        text(p.targetTableNumber, TEXT_LIMITS.short, 'the table number');
      } else {
        if (typeof p.sourceOrderId !== 'string' || !p.sourceOrderId || p.sourceOrderId.length > 64)
          invalid('Bad sourceOrderId.');
        if (p.sourceOrderId.toLowerCase() === String(p.orderId).toLowerCase())
          invalid('An order can’t be merged into itself.');
      }
      break;
    }
    default:
      break;
  }
}

// ── The outbox ──────────────────────────────────────────────────────────

export interface OutboxClock {
  /** Device time for `capturedAt`, never before the high-water mark (§6.4). */
  now(): number;
  /** Last server skew estimate (server − device, ms) and the high-water ISO time. */
  status(): { skewMs: number; highWater: string };
}

export interface OutboxOptions {
  readonly store: OutboxStore;
  readonly businessId: string;
  readonly deviceId: string;
  /** The device's signing key (`DeviceKeyStore.load()`): CNG on Windows, Keystore on Android. */
  readonly deviceKey: DeviceKey;
  /** The cached menu and pricing settings the device prices from. */
  readonly context: () => ReducerContext | Promise<ReducerContext>;
  readonly clock?: OutboxClock;
  /** `deviceCode` from the grant and the business day (grant `tz`), for `localRef` (§7.1). */
  readonly refs?: () => { deviceCode: string | null; day: string } | null;
  /** Called after every capture (the replayer sends at once, §3.8). */
  readonly onCaptured?: (result: CaptureResult) => void;
  /**
   * The actor's caps in the grant cited (`offlineGrantStaffEntry`): offline,
   * a person without `orders` captures nothing but audit events, and a tender
   * their grant doesn't list is refused here, before the cash is taken,
   * rather than rejected at sync. Not consulted for `grantId: 'online'`.
   */
  readonly capsFor?: (
    actorUserId: string,
    grantId: string,
  ) => { orders: boolean; tenders: readonly string[] } | null;
  readonly newId?: (now: number) => string;
  readonly subtle?: SubtleCrypto;
  /**
   * LAN-02: while the outlet hub is authority, the outlet-wide call label it
   * hands out (`H12`) for an offline create; null (no hub, not authority,
   * no answer in time) keeps the device's own label.
   */
  readonly hubCallLabel?: (day: string) => Promise<string | null>;
}

export interface Outbox {
  readonly businessId: string;
  readonly deviceId: string;
  capture(input: CaptureInput): Promise<CaptureResult>;
  /**
   * A full server copy of an order arrived (HTTP read, change feed `data`,
   * socket payload): it replaces the local row and the device's unsynced
   * commands are re-applied on top (rebase, §3.8). PII never reaches the row.
   */
  applyServerOrder(order: unknown, receivedAt?: number): Promise<LocalOrderView | null>;
  order(orderId: string): Promise<LocalOrderView | null>;
  openOrders(): Promise<LocalOrderView[]>;
  /** Rejected, failed and stuck commands for the sync sheet (§12.3). */
  review(): Promise<OutboxReviewRow[]>;
  /**
   * Discard a rejected or failed command (a manager action, §12.3; never a
   * stuck one, which the server may have applied): it is marked
   * `discarded` and an `audit.event` (`discard`) is captured in the same breath.
   */
  discard(
    commandId: string,
    by: { actorUserId: string; grantId: string; approval?: OfflineApproval },
  ): Promise<void>;
  /** Recompute the projection of these orders from the stored commands. */
  refreshOrders(orderIds: Iterable<string>): Promise<void>;
  /** Housekeeping: synced commands and closed orders older than 7 days (§3.9). */
  purge(now?: number): Promise<void>;
  /**
   * TAX-3: capture time (device ms) of the oldest command not yet finished
   * on the server (pending, stuck, needs review) on a B2B order, or
   * null. The replayer's status turns it into the day-3 warning / day-20 block.
   */
  oldestUnsyncedB2b(): Promise<number | null>;
}

/** TAX-3: sale commands a B2B order refuses offline once the outbox is 20 days behind. */
// Not `payment.record` or `order.voidItem`: money already received (or a
// line taken back) is always recorded, so the drawer still balances.
const B2B_SALE_KINDS: readonly OfflineCommandKind[] = ['order.addItems', 'order.discount'];

const DAY_MS = 86_400_000;
export const OUTBOX_KEEP_MS = 7 * DAY_MS;
/** TAX-3: unsent commands looked at for the B2B age (oldest first). */
const OUTBOX_B2B_SCAN_LIMIT = 2_000;
const UNSYNCED: readonly OutboxStatus[] = ['pending', 'stuck', 'needs_review', 'failed'];
/** Commands whose effect the projection shows. */
const LIVE: readonly OutboxStatus[] = ['pending', 'stuck', 'synced'];

const lower = (s: string) => s.toLowerCase();

function systemClock(): OutboxClock {
  return {
    now: () => Date.now(),
    status: () => ({ skewMs: 0, highWater: new Date().toISOString() }),
  };
}

/** A simple promise mutex: captures (seq + chain) are strictly one at a time. */
function mutex() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

export function createOutbox(opts: OutboxOptions): Outbox {
  const { store, businessId, deviceId, deviceKey } = opts;
  const clock = opts.clock ?? systemClock();
  const newId = opts.newId ?? ((now: number) => uuidv7(now));
  const exclusive = mutex();

  if (!deviceId || !deviceKey) {
    throw new OutboxCaptureError('OUTBOX_NO_DEVICE', 'This device is not paired.');
  }

  /** The commands on an order not yet finished on the server. */
  const unsyncedFor = async (orderId: string) =>
    (await store.forOrder(businessId, orderId)).filter((r) => UNSYNCED.includes(r.status));

  /** TAX-3: the stored server copy of this order says B2B. */
  async function isB2bOrder(orderId: string): Promise<boolean> {
    const rec = await store.getOrder(businessId, orderId);
    return parseJson<ServerWrapper>(rec?.server ?? null)?.b2b === true;
  }

  async function oldestUnsyncedB2b(): Promise<number | null> {
    const [open, review] = await Promise.all([
      store.unfinished(businessId, OUTBOX_B2B_SCAN_LIMIT),
      store.review(businessId),
    ]);
    const rows = [
      ...open.map((r) => ({ orderId: r.orderId, at: r.createdAt })),
      ...review
        // `failed` = refused for good by the server: no invoice, no IRN risk.
        .filter((r) => r.status === 'needs_review')
        .map((r) => ({ orderId: r.orderId, at: r.createdAt })),
    ];
    const verdict = new Map<string, boolean>();
    let oldest: number | null = null;
    for (const r of rows) {
      if (!r.orderId) continue;
      const id = lower(r.orderId);
      if (!verdict.has(id)) verdict.set(id, await isB2bOrder(id));
      if (verdict.get(id) && (oldest === null || r.at < oldest)) oldest = r.at;
    }
    return oldest;
  }

  /** §3.2 typical `dependsOn`, from the order's unsynced commands. */
  function dependenciesFor(
    kind: OfflineCommandKind,
    payload: Record<string, unknown>,
    rows: readonly OutboxRowWithResult[],
  ): string[] {
    if (rows.length === 0) return [];
    const creators = rows.filter((r) => r.kind === 'order.create' || r.kind === 'order.addItems');
    const createRow = rows.find((r) => r.kind === 'order.create');
    // LAN-02: money and status on an order wait for the merges into it.
    const merges = rows.filter((r) => r.kind === 'order.merge').map((r) => r.id);
    const lineOwner = (lineId: string) =>
      creators.find((r) => commandLineIds(rowCommand(r)).includes(lower(lineId)))?.id;
    let deps: string[];
    switch (kind) {
      case 'order.addItems':
        // The create and the earlier rounds: rounds land on the server in the
        // order they were taken, so its line order (bill, KOT, the paisa the
        // tax allocation rounds onto the last line) matches the device's.
        deps = creators.map((r) => r.id);
        break;
      case 'order.discount':
        deps = [...(createRow ? [createRow.id] : []), ...merges];
        break;
      case 'audit.event':
        deps = createRow ? [createRow.id] : [];
        break;
      case 'order.kot':
        deps = creators.map((r) => r.id);
        break;
      case 'payment.record':
        deps = [...creators.map((r) => r.id), ...merges];
        break;
      case 'order.voidItem': {
        const owner = lineOwner(String(payload.itemId ?? ''));
        deps = owner ? [owner] : [];
        break;
      }
      case 'kds.itemStatus': {
        const ids = Array.isArray(payload.itemIds) ? (payload.itemIds as string[]) : [];
        deps = [...new Set(ids.map(lineOwner).filter((x): x is string => !!x))];
        break;
      }
      case 'order.status':
        deps = rows.map((r) => r.id);
        break;
      case 'order.transfer':
      case 'order.merge':
        // The order's create and rounds (a merge adds the source's, below).
        deps = creators.map((r) => r.id);
        break;
      default:
        deps = [];
    }
    const max = OFFLINE_SYNC_LIMITS.maxDependsOn;
    if (deps.length > max) {
      // Seq order already serialises them; keep the create and the latest ones.
      const keep = createRow && deps.includes(createRow.id) ? [createRow.id] : [];
      deps = [...keep, ...deps.filter((d) => !keep.includes(d)).slice(-(max - keep.length))];
    }
    return deps;
  }

  async function readView(
    orderId: string,
  ): Promise<{ rec: OrdersLocalRecord | null; view: LocalOrderView | null }> {
    const rec = await store.getOrder(businessId, orderId);
    return { rec, view: rec ? viewOf(rec) : null };
  }

  function projectionStep(
    orderId: string,
    order: LocalOrder,
    summary: SyncedSummary,
    server: string | null,
    pendingCount: number,
    prevClosedAt: number | null,
    now: number,
  ): BridgeStep {
    const closed = localOrderClosed(order) && pendingCount === 0;
    return outboxSteps.putOrder({
      businessId,
      orderId,
      status: order.status,
      server,
      local: JSON.stringify({ v: 1, order, summary } satisfies LocalWrapper),
      pendingCount,
      closedAt: closed ? (prevClosedAt ?? now) : null,
      now,
    });
  }

  /** Rebuild one order's row from its server copy and stored commands. */
  async function rebuildSteps(orderId: string, now: number): Promise<BridgeStep[]> {
    const [rows, rec] = await Promise.all([
      store.forOrder(businessId, orderId),
      store.getOrder(businessId, orderId),
    ]);
    const serverWrap = parseJson<ServerWrapper>(rec?.server ?? null);
    const ctx = await opts.context();
    const summary: SyncedSummary = { flags: [] };
    const copyAt = serverWrap?.receivedAt ?? -1;
    let summaryAt = -1;
    let moneyUncertain = false;
    const apply: OfflineCommand[] = [];
    for (const row of rows) {
      const result = parseStoredResult(row.result);
      if (row.status === 'synced' && result) {
        const refs = (result.refs ?? {}) as Record<string, unknown>;
        if (typeof refs.orderNumber === 'string') summary.orderNumber = refs.orderNumber;
        if (typeof refs.dailyNumber === 'number') summary.dailyNumber = refs.dailyNumber;
        if (typeof refs.invoiceNumber === 'string') summary.invoiceNumber = refs.invoiceNumber;
        if (result.server && result.at >= summaryAt) {
          summary.server = result.server;
          summaryAt = result.at;
        }
        for (const f of result.flags ?? []) if (!summary.flags.includes(f)) summary.flags.push(f);
      }
      if (!LIVE.includes(row.status)) continue;
      if (row.status === 'synced' && serverWrap) {
        // A copy that lists its payments dedupes them by id in the reducer
        // (and lines by id, statuses by rank), so every command is folded
        // again on top of it. A copy that doesn't (a feed row) can't tell
        // whether a payment synced before it arrived is in it: those are
        // taken as in it, later ones folded, and the row marked uncertain.
        if (
          row.kind === 'payment.record' &&
          !serverWrap.order.paymentIdsKnown &&
          (result?.at ?? 0) <= copyAt
        ) {
          continue;
        }
      }
      if (
        row.kind === 'payment.record' &&
        serverWrap &&
        !serverWrap.order.paymentIdsKnown &&
        (row.status !== 'synced' || (result?.at ?? 0) > copyAt)
      ) {
        moneyUncertain = true;
      }
      apply.push(rowCommand(row));
    }
    const rebased = rebaseOrder(serverWrap?.order ?? null, apply, ctx);
    if (!rebased) return rec ? [outboxSteps.deleteOrder(businessId, orderId)] : [];
    const pending = rows.filter((r) => r.status === 'pending' || r.status === 'stuck').length;
    let order = rebased;
    // Everything sent: the server's own figures beat the device's estimate.
    if (pending === 0 && summary.server && summaryAt > copyAt) {
      order = {
        ...order,
        balanceDue: summary.server.balanceDue,
        paymentStatus: summary.server.paymentStatus,
        amountPaid: Math.max(
          0,
          Math.round((summary.server.total - summary.server.balanceDue) * 100) / 100,
        ),
      };
      moneyUncertain = false;
    }
    if (moneyUncertain) summary.moneyUncertain = true;
    // OFF-05a: the tracking token lives in the create command and on the
    // row; a server copy that doesn't carry it keeps the device's.
    const before = parseJson<LocalWrapper>(rec?.local ?? null)?.order;
    const trackingToken = order.trackingToken ?? before?.trackingToken;
    const merged: LocalOrder = {
      ...order,
      ...(trackingToken && { trackingToken }),
      orderNumber: order.orderNumber ?? summary.orderNumber ?? null,
      dailyNumber: order.dailyNumber ?? summary.dailyNumber ?? null,
      offlineFlags: [...new Set([...order.offlineFlags, ...summary.flags])],
    };
    return [
      projectionStep(
        orderId,
        merged,
        summary,
        rec?.server ?? null,
        pending,
        rec?.closedAt ?? null,
        now,
      ),
    ];
  }

  async function capture(input: CaptureInput): Promise<CaptureResult> {
    checkPayload(input);
    if (opts.capsFor && input.grantId !== OFFLINE_ONLINE_GRANT && input.kind !== 'audit.event') {
      const caps = opts.capsFor(input.actorUserId, input.grantId);
      if (!caps?.orders) {
        throw new OutboxCaptureError(
          'OUTBOX_NOT_ALLOWED',
          'This person may not take orders offline.',
        );
      }
      // The tenders this capture takes: a payment's, or an instant sale's (ORD-3).
      const methods =
        input.kind === 'payment.record'
          ? [input.payload.method]
          : input.kind === 'order.create'
            ? (input.payload.settle?.payments ?? []).map((t) => t.method)
            : [];
      for (const method of methods) {
        const tender = OFFLINE_TENDER_OF_METHOD[method as OfflineSyncTender];
        if (!tender || !caps.tenders.includes(tender)) {
          throw new OutboxCaptureError(
            'OUTBOX_TENDER_UNAVAILABLE',
            'This tender is not allowed offline for this person.',
          );
        }
      }
    }
    // TAX-3 (§9 Q13): offline, a B2B order takes no new sale once this
    // device has held a B2B sale unsynced for 20 days. The envelope is
    // unchanged; only the capture is refused, before anything is stored.
    if (
      input.grantId !== OFFLINE_ONLINE_GRANT &&
      B2B_SALE_KINDS.includes(input.kind) &&
      typeof (input.payload as { orderId?: unknown }).orderId === 'string' &&
      (await isB2bOrder(lower((input.payload as { orderId: string }).orderId)))
    ) {
      const stage = einvoiceOfflineStage(await oldestUnsyncedB2b(), clock.now());
      if (stage === 'block') {
        throw new OutboxCaptureError(
          'OUTBOX_B2B_SYNC_OVERDUE',
          `A B2B sale on this device has not synced for ${EINVOICE_OFFLINE_POLICY.blockAfterDays} days. Connect to the internet before taking more B2B sales.`,
        );
      }
    }
    return exclusive(async () => {
      const ctx = await opts.context();
      const now = clock.now();
      const id = lower(newId(now));
      const payload: Record<string, unknown> = structuredClone(input.payload) as Record<
        string,
        unknown
      >;
      const offline: OfflineCommandFields = {};
      let orderId: string | null = null;
      let lineIds: string[] = [];
      let paymentId: string | undefined;
      const isOffline = input.grantId !== OFFLINE_ONLINE_GRANT;

      const priceLines = (items: CaptureLine[], ids: string[]) => {
        try {
          return priceLocalLines(items as SubmittedLine[], ids, ctx);
        } catch (e) {
          throw new OutboxCaptureError(
            'OUTBOX_ITEM_NOT_ON_MENU',
            e instanceof Error ? e.message : 'An item is not on this device’s menu.',
          );
        }
      };
      // Lines go out as the route DTO wants them: name and basePrice from the
      // menu the device priced from (the server ignores both offline and checks
      // them online, so a stale online cart fails loudly as it always has).
      const dtoLines = (items: CaptureLine[], priced: ReturnType<typeof priceLines>) =>
        items.map((line, i) => ({
          menuItemId: line.menuItemId,
          name: priced[i]!.name,
          quantity: line.quantity,
          basePrice: priced[i]!.basePrice,
          ...(line.modifiers ? { modifiers: line.modifiers } : {}),
          ...(line.variantId ? { variantId: line.variantId } : {}),
          ...(line.discount ? { discount: line.discount } : {}),
          ...(line.soldBy ? { soldBy: line.soldBy } : {}),
        }));

      let refSteps: BridgeStep[] = [];
      if (input.kind === 'order.create') {
        orderId = lower(newId(now));
        const items = input.payload.items;
        lineIds = items.map(() => lower(newId(now)));
        const priced = priceLines(items, lineIds);
        payload.items = dtoLines(items, priced);
        payload.idempotencyKey = id;
        offline.orderId = orderId;
        offline.lineIds = lineIds;
        offline.capturedUnitPrices = capturedUnitPrices(priced);
        // ORD-3: one client-minted id per payment of an instant sale.
        const tenders = input.payload.settle?.payments ?? [];
        if (tenders.length > 0) offline.paymentIds = tenders.map(() => lower(newId(now)));
        if (isOffline) {
          // OFF-05a: where the guest finds the tax invoice once this syncs.
          offline.trackingToken = uuidv4();
          const r = opts.refs?.();
          if (r?.deviceCode && /^[A-Z0-9]{1,4}$/.test(r.deviceCode)) {
            const next = await store.refs(businessId, r.day);
            offline.localRef = `${r.deviceCode}-${String(next.nextRef).padStart(4, '0')}`;
            if (/^[A-Z]{1,2}$/.test(r.deviceCode))
              offline.callLabel = `${r.deviceCode}${next.nextCall % 10000}`;
            refSteps = [
              outboxSteps.putRefs(businessId, r.day, next.nextRef + 1, next.nextCall + 1),
            ];
          }
          // LAN-02: under the hub, one outlet-wide label sequence (`H12`).
          if (r && opts.hubCallLabel) {
            const hub = await Promise.race([
              opts.hubCallLabel(r.day).catch(() => null),
              new Promise<null>((res) => setTimeout(() => res(null), 1_500)),
            ]);
            if (typeof hub === 'string' && /^H\d{1,4}$/.test(hub)) offline.callLabel = hub;
          }
        }
      } else if (input.kind === 'order.addItems') {
        orderId = lower(input.payload.orderId);
        const items = input.payload.items;
        lineIds = items.map(() => lower(newId(now)));
        const priced = priceLines(items, lineIds);
        payload.items = dtoLines(items, priced);
        offline.lineIds = lineIds;
        offline.capturedUnitPrices = capturedUnitPrices(priced);
      } else if (input.kind === 'payment.record') {
        orderId = lower(input.payload.orderId);
        paymentId = lower(newId(now));
        offline.paymentId = paymentId;
        // §4.1 fallback: the device's bill is paid in full by this payment.
        if (payload.settles === true && isOffline) offline.settles = true;
        delete payload.settles;
      } else if ('orderId' in input.payload && typeof input.payload.orderId === 'string') {
        orderId = lower(input.payload.orderId);
      }
      if (orderId && input.kind !== 'order.create') payload.orderId = orderId;
      // LAN-02: the hub that is authority rides in `offline.hub`.
      if (input.kind === 'order.transfer' || input.kind === 'order.merge') {
        offline.hub = String(payload.hub);
        delete payload.hub;
      }
      let sourceId: string | null = null;
      if (input.kind === 'order.merge') {
        sourceId = lower(input.payload.sourceOrderId);
        payload.sourceOrderId = sourceId;
      }

      const { rec, view } = orderId ? await readView(orderId) : { rec: null, view: null };
      const rows = orderId && input.kind !== 'order.create' ? await unsyncedFor(orderId) : [];
      let dependsOn = dependenciesFor(input.kind, payload, rows);
      // LAN-02: an order another till made (seen on the hub's replica) names
      // the commands that made it and its lines (`origin`). Citing them means
      // that if the hub is lost and the tills reach the cloud on their own,
      // the server waits for the order instead of refusing this command.
      const origin = view?.order.origin;
      if (origin && input.kind !== 'order.create') {
        const ownCreate = rows.some((r) => r.kind === 'order.create');
        const extra: string[] = [];
        if (input.kind === 'order.voidItem') {
          const by = origin.lines[lower(String(payload.itemId ?? ''))];
          if (by) extra.push(by);
        } else if (input.kind === 'kds.itemStatus') {
          const ids = Array.isArray(payload.itemIds) ? (payload.itemIds as string[]) : [];
          for (const l of ids) {
            const by = origin.lines[lower(l)];
            if (by) extra.push(by);
          }
        } else if (origin.create && !ownCreate) {
          extra.push(origin.create);
        }
        // A merge another till made into this order: money and status wait for it.
        if (
          input.kind === 'payment.record' ||
          input.kind === 'order.discount' ||
          input.kind === 'order.status'
        ) {
          extra.push(...(origin.merges ?? []));
        }
        const own = new Set(rows.map((r) => r.id));
        const added = extra.filter((d) => d !== id && !own.has(d) && !dependsOn.includes(d));
        if (added.length) {
          dependsOn = [...dependsOn, ...new Set(added)].slice(-OFFLINE_SYNC_LIMITS.maxDependsOn);
        }
      }
      const source = sourceId ? await readView(sourceId) : { rec: null, view: null };
      if (
        source.view?.order.origin?.create &&
        !dependsOn.includes(source.view.order.origin.create)
      ) {
        dependsOn = [...dependsOn, source.view.order.origin.create].slice(
          -OFFLINE_SYNC_LIMITS.maxDependsOn,
        );
      }
      if (sourceId) {
        // The source's unsent create and rounds go first too.
        const srcRows = await unsyncedFor(sourceId);
        const srcDeps = srcRows
          .filter((r) => r.kind === 'order.create' || r.kind === 'order.addItems')
          .map((r) => r.id);
        dependsOn = [...new Set([...dependsOn, ...srcDeps])].slice(
          -OFFLINE_SYNC_LIMITS.maxDependsOn,
        );
      }

      // The bill the device showed (§4.1: till promotions are re-priced and
      // flagged by the server when it differs). Computed, never trusted.
      const draftCommand = (fields: OfflineCommandFields): OfflineCommand => ({
        v: OFFLINE_COMMAND_VERSION,
        id,
        businessId,
        deviceId,
        seq: 0,
        prevHash: '',
        actorUserId: input.actorUserId,
        capturedAt: new Date(now).toISOString(),
        clock: clock.status(),
        grantId: input.grantId,
        menuRevision: ctx.menu.revision,
        kind: input.kind,
        dependsOn,
        payload: Object.keys(fields).length ? { ...payload, offline: fields } : { ...payload },
        ...(input.approval && { approval: input.approval }),
        sig: '',
      });
      if (input.kind === 'order.create') {
        const draft = applyCommand({}, draftCommand(offline), ctx)[orderId!];
        if (draft) offline.capturedTotal = draft.pricing.total;
        // ORD-3: a counter sale with something to pay is captured paid.
        if (
          input.payload.settle &&
          input.payload.settle.payments.length === 0 &&
          (draft?.pricing.total ?? 0) > 0.005
        ) {
          invalid('Take the payment for this sale.');
        }
      }

      const { seq: lastSeq, lastHash } = await store.seq(deviceId);
      const unsigned: Omit<OfflineCommand, 'sig'> = {
        ...draftCommand(offline),
        seq: lastSeq + 1,
        prevHash: lastHash,
      };
      delete (unsigned as Partial<OfflineCommand>).sig;
      const signingInput = offlineCommandSigningInput(unsigned);
      if (signingInput.length > OFFLINE_SYNC_LIMITS.maxCommandBytes) {
        throw new OutboxCaptureError('OUTBOX_TOO_LARGE', 'This command is too large to send.');
      }
      const sig = await deviceKey.sign(signingInput);
      const command: OfflineCommand = { ...unsigned, sig };
      // Never store what the server would refuse as malformed.
      const shape = offlineCommandShapeError(command);
      if (shape || offlineFieldsOf(command.payload) === null)
        invalid(`Malformed command (${shape ?? 'offline'}).`);
      const canonical = canonicalJson(command);
      const hash = await commandHash(signingInput, opts.subtle);

      const steps: BridgeStep[] = [
        outboxSteps.enqueue({
          id,
          businessId,
          deviceId,
          seq: command.seq,
          kind: command.kind,
          orderId,
          dependsOn,
          canonical,
          hash,
          now,
        }),
        outboxSteps.advanceSeq(deviceId, command.seq, hash),
        ...refSteps,
      ];
      let order: LocalOrder | null = null;
      if (orderId) {
        const base: Record<string, LocalOrder> = view ? { [orderId]: view.order } : {};
        if (sourceId && source.view) base[sourceId] = source.view.order;
        const after = applyCommand(base, command, ctx);
        order = after[orderId] ?? null;
        // A merge also cancels the source on this device.
        const merged = sourceId ? after[sourceId] : undefined;
        if (sourceId && merged && source.view && merged !== source.view.order) {
          steps.push(
            projectionStep(
              sourceId,
              merged,
              source.view.summary ?? { flags: [] },
              source.rec?.server ?? null,
              source.view.pendingCount,
              source.rec?.closedAt ?? null,
              now,
            ),
          );
        }
        if (order) {
          const pendingCount = (view?.pendingCount ?? 0) + 1;
          steps.push(
            projectionStep(
              orderId,
              order,
              view?.summary ?? { flags: [] },
              rec?.server ?? null,
              pendingCount,
              rec?.closedAt ?? null,
              now,
            ),
          );
        }
      }
      // One transaction: the command, the seq bump, the refs and the projection.
      await store.batch(steps);
      const result: CaptureResult = {
        commandId: id,
        seq: command.seq,
        orderId,
        lineIds,
        ...(paymentId && { paymentId }),
        order,
      };
      opts.onCaptured?.(result);
      return result;
    });
  }

  return {
    businessId,
    deviceId,
    capture,
    async applyServerOrder(raw, receivedAt) {
      // FND-2: `businessId` is the wire name; `restaurantId` is the deprecated
      // alias older servers, the hub replica and saved copies may still carry.
      const keys = raw as { businessId?: unknown; restaurantId?: unknown } | null;
      const owner = keys?.businessId ?? keys?.restaurantId;
      if (owner !== undefined && owner !== businessId) return null; // another business's order
      const order = localOrderFromServer(raw);
      if (!order) return null;
      return exclusive(async () => {
        const now = receivedAt ?? clock.now();
        const rec = await store.getOrder(businessId, order.id);
        const server = JSON.stringify({
          receivedAt: now,
          order,
          ...(isB2bServerOrder(raw) && { b2b: true }),
        } satisfies ServerWrapper);
        // Write the server copy, then rebuild the projection on top of it.
        await store.batch([
          outboxSteps.putOrder({
            businessId,
            orderId: order.id,
            status: order.status,
            server,
            local:
              rec?.local ??
              JSON.stringify({ v: 1, order, summary: { flags: [] } } satisfies LocalWrapper),
            pendingCount: rec?.pendingCount ?? 0,
            closedAt: rec?.closedAt ?? null,
            now,
          }),
        ]);
        await store.batch(await rebuildSteps(order.id, now));
        const fresh = await store.getOrder(businessId, order.id);
        return fresh ? viewOf(fresh) : null;
      });
    },
    async order(orderId) {
      const rec = await store.getOrder(businessId, lower(orderId));
      return rec ? viewOf(rec) : null;
    },
    async openOrders() {
      return (await store.listOpenOrders(businessId))
        .map(viewOf)
        .filter((v): v is LocalOrderView => v !== null);
    },
    review: () => store.review(businessId),
    oldestUnsyncedB2b,
    async discard(commandId, by) {
      const row = await store.get(businessId, commandId);
      // Only a definitive answer can be discarded: a stuck command may have
      // been committed by the server behind a failed response (a payment
      // discarded and taken again would be taken twice).
      if (!row || !['needs_review', 'failed'].includes(row.status)) return;
      const now = clock.now();
      await store.batch([
        outboxSteps.setStatus(
          commandId,
          { businessId, deviceId },
          row.status,
          'discarded',
          now,
          now,
        ),
      ]);
      if (row.orderId)
        await exclusive(async () => store.batch(await rebuildSteps(row.orderId!, now)));
      await capture({
        kind: 'audit.event',
        // No orderId: the order's own create may be the discarded command.
        payload: { event: 'discard', reason: row.kind, count: 1 },
        actorUserId: by.actorUserId,
        grantId: by.grantId,
        ...(by.approval && { approval: by.approval }),
      });
    },
    async refreshOrders(orderIds) {
      const ids = [...new Set(orderIds)];
      if (ids.length === 0) return;
      await exclusive(async () => {
        const now = clock.now();
        const steps: BridgeStep[] = [];
        for (const id of ids) steps.push(...(await rebuildSteps(id, now)));
        await store.batch(steps);
      });
    },
    async purge(now = clock.now()) {
      const before = now - OUTBOX_KEEP_MS;
      const day = new Date(before).toISOString().slice(0, 10);
      await store.purge(before, day);
    },
  };
}
