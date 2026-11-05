/**
 * The read-class registry (read-layer-brief §3, §4.2, READ-00). Every query
 * family is one of:
 *
 * - **A** persist and show instantly: written to the device's read cache,
 *   restored on boot, labelled with its age when not fresh;
 * - **B** memory only (the default for anything not listed);
 * - **C** never cached: money, Customer PII, admin. Memory for as long as the
 *   screen shows it (`gcTime` ≤ 60 s), never persisted, never in the SW.
 *
 * Deny by default: a family is A only if it is listed here as A, and
 * `test/read-classes.test.ts` walks every exported key builder to prove no
 * money, PII or admin family can be persisted. Persisting itself (the
 * per-query persister, READ-03) reads this table; nothing persists yet.
 *
 * Projections run on the **wire DTO** (`toPersistedOrder`, `toPersistedTable`,
 * `menuForRole` in `@ocopus/domain`): class-A query functions must return the
 * raw response and parse in `select` (brief §4.3), because a parsed view may
 * already have copied a guest name into a field the projection doesn't know
 * (`OrderView.customerName`). READ-03 makes that switch before anything is
 * written.
 */

import { USER_ROLES, getRoleRank } from '@ocopus/domain/browser';

export type ReadClass = 'A' | 'B' | 'C';
export type ReadScope = 'business' | 'user+business';
/** A projection the persister runs before writing (brief §4.3). */
export type ReadProjection =
  | 'menuForRole'
  | 'orderNoPii'
  | 'tableNoGuests'
  | 'floorNoSecrets'
  | 'shellContext'
  | 'capabilitySet'
  | 'paymentNoPii'
  | 'outletsNoMoney';

/**
 * OFF-04b (read-layer-brief §3.4, user decision 2026-10-16): a class-B
 * business-figures family that an owner's or manager's device may keep, in
 * the same encrypted per-user store, so the dashboard and Owner home show
 * saved figures offline. Only when the namespace was reconciled for a
 * MANAGER+ role (never STAFF, never ACCOUNTANT); projection before persist
 * as for class A; a demotion wipes the namespace (§9.2).
 */
export type PersistFor = 'manager';

export interface ReadPolicy {
  readonly class: ReadClass;
  /** Class A (and `persistFor`): entries older than this are deleted on read and never shown. */
  readonly maxAgeMs?: number;
  readonly scope?: ReadScope;
  readonly projection?: ReadProjection;
  readonly persistFor?: PersistFor;
}

const M = 60_000;
const H = 60 * M;
const D = 24 * H;

/**
 * Key patterns, segment by segment. `*` matches one segment (an id or a
 * params object), `**` the rest of the key (zero or more segments). The
 * first matching row wins, so specific rows sit above general ones.
 */
export const READ_CLASSES: readonly (readonly [readonly string[], ReadPolicy])[] = [
  // ── Class A (brief §3; D-R5 maxAge) ──
  [
    ['biz', '*', 'menu'],
    { class: 'A', maxAgeMs: 72 * H, scope: 'business', projection: 'menuForRole' },
  ],
  [['biz', '*', 'pos', 'favorites'], { class: 'A', maxAgeMs: 30 * D, scope: 'user+business' }],
  // `GET …/tables` carries reservations, the QR token and the session PIN:
  // only the allow-listed table fields are stored.
  [
    ['biz', '*', 'pos', 'tables'],
    { class: 'A', maxAgeMs: 12 * H, scope: 'business', projection: 'tableNoGuests' },
  ],
  [
    ['biz', '*', 'pos', 'open-orders'],
    { class: 'A', maxAgeMs: 12 * H, scope: 'business', projection: 'orderNoPii' },
  ],
  // The KDS board per station (`KitchenDisplay`). The orders workspace list
  // (`orders/active/*`) stays B: it holds QR approvals with guest contact.
  [
    ['biz', '*', 'orders', 'kds', '*'],
    { class: 'A', maxAgeMs: 12 * H, scope: 'business', projection: 'orderNoPii' },
  ],
  [['biz', '*', 'kitchen-stations'], { class: 'A', maxAgeMs: 7 * D, scope: 'business' }],
  // The plan's full table rows carry today's bookings (guest names) and the
  // session: every table goes through the table allow-list (part C).
  [
    ['biz', '*', 'tables', 'floor-areas'],
    { class: 'A', maxAgeMs: 7 * D, scope: 'business', projection: 'floorNoSecrets' },
  ],
  // Reservations (guest names, notes) are dropped before persisting (D-R6).
  [
    ['biz', '*', 'tables', 'list'],
    { class: 'A', maxAgeMs: 12 * H, scope: 'business', projection: 'tableNoGuests' },
  ],
  [['biz', '*', 'inventory', 'stock-states'], { class: 'A', maxAgeMs: 1 * H, scope: 'business' }],
  // The shell for a cold offline start (READ-08, brief §6.3): the business
  // context (identity, palette, timezone, currency, role, tier, features; no
  // billing dates or plan source) and the evaluated capability set. Written
  // by the tenant layout, not a query; the offline window is the menu's.
  [
    ['biz', '*', 'shell', 'context'],
    { class: 'A', maxAgeMs: 72 * H, scope: 'business', projection: 'shellContext' },
  ],
  [
    ['biz', '*', 'shell', 'capabilities'],
    { class: 'A', maxAgeMs: 72 * H, scope: 'business', projection: 'capabilitySet' },
  ],

  // ── Class B kept on an owner's / manager's device (OFF-04b, §3.4) ──
  // Today's figures for the dashboard and Owner home, the approvals waiting
  // and the owner's alerts: encrypted per user, MANAGER+ only, a day at most.
  [
    ['biz', '*', 'owner', 'today'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],
  [
    ['biz', '*', 'owner', 'approvals'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],
  [
    ['biz', '*', 'owner', 'alerts'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],
  // The account's outlets today, saved under the business that showed it:
  // without money (a demotion in another outlet wouldn't wipe this copy).
  [
    ['biz', '*', 'owner', 'outlets-today'],
    {
      class: 'B',
      maxAgeMs: 24 * H,
      scope: 'user+business',
      persistFor: 'manager',
      projection: 'outletsNoMoney',
    },
  ],
  [
    ['biz', '*', 'analytics', 'home', '*', '*'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],
  [
    ['biz', '*', 'analytics', 'overview', '*', '*'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],
  // Payments: the guest's name and gateway/transaction references are dropped.
  [
    ['biz', '*', 'finance', 'payments', 'list', '*'],
    {
      class: 'B',
      maxAgeMs: 24 * H,
      scope: 'user+business',
      persistFor: 'manager',
      projection: 'paymentNoPii',
    },
  ],
  [
    ['biz', '*', 'finance', 'payments', 'summary', '*', '*'],
    { class: 'B', maxAgeMs: 24 * H, scope: 'user+business', persistFor: 'manager' },
  ],

  // ── Class C: money, Customer PII, admin, transcripts (brief §3, §9.6) ──
  [['biz', '*', 'pos', 'quote', '**'], { class: 'C' }],
  [['biz', '*', 'pos', 'customer', '**'], { class: 'C' }],
  [['biz', '*', 'orders', 'summary', '**'], { class: 'C' }],
  [['biz', '*', 'orders', 'stats', '**'], { class: 'C' }],
  [['biz', '*', 'orders', 'payments', '**'], { class: 'C' }],
  [['biz', '*', 'orders', 'refunds', '**'], { class: 'C' }],
  [['biz', '*', 'orders', 'einvoice', '**'], { class: 'C' }],
  [['biz', '*', 'catalog', 'recipe', '**'], { class: 'C' }],
  [['biz', '*', 'catalog', 'costing', '**'], { class: 'C' }],
  [['biz', '*', 'catalog', 'recipe-summary', '**'], { class: 'C' }],
  [['biz', '*', 'catalog', 'group-recipes', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'purchasing', '**'], { class: 'C' }],
  // RX-02: suppliers carry the opening payable and the bank last 4.
  [['biz', '*', 'inventory', 'suppliers', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'supplier', '**'], { class: 'C' }],
  // RX-04: goods receipts carry costs, landed charges and supplier invoices.
  [['biz', '*', 'inventory', 'goods-receipts', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'goods-receipt', '**'], { class: 'C' }],
  // RX-10: transfers carry values at cost (cost roles) and other outlets' names.
  [['biz', '*', 'inventory', 'transfers', '**'], { class: 'C' }],
  // RX-05: purchase bills carry costs, tax and supplier invoices.
  [['biz', '*', 'inventory', 'purchase-bills', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'purchase-bill', '**'], { class: 'C' }],
  // RX-06: purchase returns carry costs, tax and debit notes.
  [['biz', '*', 'inventory', 'purchase-returns', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'purchase-return', '**'], { class: 'C' }],
  // RX-07: payables and vendor payments carry money owed and paid.
  [['biz', '*', 'inventory', 'payables', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'vendor-payments', '**'], { class: 'C' }],
  [['biz', '*', 'inventory', 'vendor-payment', '**'], { class: 'C' }],
  // RX-31: receivables on account (money owed, receipts, credit room).
  [['biz', '*', 'receivables', '**'], { class: 'C' }],
  // RX-48: store credit wallets and gift vouchers (money held for customers).
  [['biz', '*', 'stored-value', '**'], { class: 'C' }],
  // RX-49: alteration tickets carry a customer's measurements and notes.
  [['biz', '*', 'alterations', '**'], { class: 'C' }],
  // RX-70: estimates carry customer names; never kept on a device.
  [['biz', '*', 'estimates', '**'], { class: 'C' }],
  // RX-47: reorder suggestions name other outlets (warehouses) and their on hand.
  [['biz', '*', 'inventory', 'replenishment', '**'], { class: 'C' }],
  [['biz', '*', 'purchasing', '**'], { class: 'C' }],
  [['biz', '*', 'finance', '**'], { class: 'C' }],
  [['biz', '*', 'expenses', '**'], { class: 'C' }],
  [['biz', '*', 'tax', '**'], { class: 'C' }],
  [['biz', '*', 'settings-tax', '**'], { class: 'C' }],
  [['biz', '*', 'settings-tax-regimes', '**'], { class: 'C' }],
  [['biz', '*', 'analytics', '**'], { class: 'C' }],
  [['biz', '*', 'reports', '**'], { class: 'C' }],
  [['biz', '*', 'owner', '**'], { class: 'C' }],
  [['biz', '*', 'daily-summary', '**'], { class: 'C' }],
  [['biz', '*', 'customers', '**'], { class: 'C' }],
  [['biz', '*', 'loyalty', '**'], { class: 'C' }],
  // UI-4e: coupon detail carries redemption names and the discount given;
  // campaign detail masked recipients and the came-back count.
  [['biz', '*', 'coupons', 'detail', '**'], { class: 'C' }],
  [['biz', '*', 'campaigns', 'detail', '**'], { class: 'C' }],
  [['biz', '*', 'billing', '**'], { class: 'C' }],
  [['biz', '*', 'agent', '**'], { class: 'C' }],
  [['biz', '*', 'payment-credentials', '**'], { class: 'C' }],
  [['admin', '**'], { class: 'C' }],
  // RX-38 Brand HQ: every outlet's sales and stock value (money).
  [['franchise', '**'], { class: 'C' }],
  [['account', 'sessions', '**'], { class: 'C' }],
  [['account', 'subscription', '**'], { class: 'C' }],
  [['account', 'plans', '**'], { class: 'C' }],
  [['account', 'billing', '**'], { class: 'C' }],
  [['account', 'usage', '**'], { class: 'C' }],
];

const DEFAULT_POLICY: ReadPolicy = { class: 'B' };

function matches(pattern: readonly string[], key: readonly unknown[]): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i];
    if (p === '**') return true;
    if (i >= key.length) return false;
    if (p === '*') continue;
    if (key[i] !== p) return false;
  }
  return key.length === pattern.length;
}

/** The policy for a query key: the first matching row, else class B. */
export function readPolicyOf(queryKey: readonly unknown[]): ReadPolicy {
  for (const [pattern, policy] of READ_CLASSES) {
    if (matches(pattern, queryKey)) return policy;
  }
  return DEFAULT_POLICY;
}

export function readClassOf(queryKey: readonly unknown[]): ReadClass {
  return readPolicyOf(queryKey).class;
}

/** A row the persister may handle at all: class A, or an OFF-04b `persistFor` family. */
export function isPersistablePolicy(policy: ReadPolicy): boolean {
  return policy.class === 'A' || policy.persistFor === 'manager';
}

/**
 * Guard for the persister (READ-03): only class A, and (OFF-04b) the
 * `persistFor: 'manager'` families, may be written to a device. Throws for
 * anything else, so a mis-wired call fails loudly in development and tests
 * instead of quietly persisting money or PII. The role half of a
 * `persistFor` row is checked on every read and write ({@link mayPersistFor}).
 */
export function assertPersistable(queryKey: readonly unknown[]): ReadPolicy {
  const policy = readPolicyOf(queryKey);
  if (!isPersistablePolicy(policy)) {
    throw new Error(
      `Query key ${JSON.stringify(queryKey)} is class ${policy.class}; only class A (and owner figures on a manager's device) may be persisted`,
    );
  }
  return policy;
}

/** MANAGER and above (owners, franchise owners); never STAFF or ACCOUNTANT. */
export function isManagerRole(role: string | null | undefined): boolean {
  return (
    !!role && role !== USER_ROLES.ACCOUNTANT && getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)
  );
}

/**
 * May this device keep (and show from the device) a family for this role?
 * Class A: yes. `persistFor: 'manager'`: only for a MANAGER+ role. Anything
 * else: no.
 */
export function mayPersistFor(policy: ReadPolicy, role: string | null | undefined): boolean {
  if (policy.class === 'A') return true;
  return policy.persistFor === 'manager' && isManagerRole(role);
}

/** Class C queries stay in memory at most this long after the screen lets go. */
export const CLASS_C_GC_MS = 60_000;
