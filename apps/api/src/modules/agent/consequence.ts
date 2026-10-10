import {
  DESTRUCTIVE_TOOL_NAMES,
  normalizeToolName,
} from 'src/modules/mcp/destructive-tools';

/**
 * Plain-language summary of what a tool call will do, shown above Approve and
 * Reject.
 *
 * The approval card used to say "approve `update-order-status`?" and print the
 * raw input as JSON. That asks an operator to read a function signature and
 * decide whether it is safe, at the exact moment they are least inclined to —
 * mid-shift, mid-conversation. "Mark order ORD-1043 as cancelled" is the same
 * information in the form the decision actually needs.
 *
 * Two layers, deliberately:
 *
 *  - **Templates** for the calls that matter most: the 17 canonical
 *    destructive tools plus the money path. A lookup table over 204 tools
 *    would be stale within a release; a table over the two dozen that can lose
 *    money or destroy records is worth maintaining by hand, and it is the same
 *    set `destructive-tools.ts` already pins.
 *  - **A generic form** for everything else, built from the verb and the noun
 *    phrase in the tool name. The approval gate is default-deny, so most calls
 *    that pause will never have a template, and the fallback has to be a real
 *    sentence rather than an apology for not having one.
 *
 * No `ai` import: this is called from inside the streaming path but must stay
 * unit-testable under the CommonJS Jest transform.
 */

export type ConsequenceSeverity = 'high' | 'medium';

export interface ToolConsequence {
  /** One sentence, in the imperative — what approving this will do. */
  text: string;
  severity: ConsequenceSeverity;
}

export interface ConsequenceContext {
  /** ISO 4217 code from the business, so amounts read in its own currency. */
  currency?: string;
}

/* -------------------------------------------------------------------------- *
 * Value formatting
 * -------------------------------------------------------------------------- */

/**
 * Format an amount in the business's currency.
 *
 * Falls back to `INR 450.00` when the runtime has no ICU data for the
 * currency — a slightly clumsy string beats `NaN` or a thrown error on the one
 * line whose entire job is telling someone how much money is about to move.
 */
function money(value: unknown, currency = 'INR'): string {
  const amount = typeof value === 'string' ? Number(value) : value;
  if (typeof amount !== 'number' || Number.isNaN(amount)) return 'an amount';
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function num(value: unknown): string {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || Number.isNaN(parsed)) return 'some';
  return String(parsed);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Human-recognisable identifiers, checked before falling back to a UUID. */
const REFERENCE_KEYS = [
  'orderNumber',
  'paymentNumber',
  'invoiceNumber',
  'name',
  'title',
  'code',
];

/**
 * A short reference to whichever record the input names, or null.
 *
 * Prefers a number a person would recognise (`ORD-1043`) over a UUID, and
 * truncates the UUID when that is all there is — the first segment tells two
 * records apart on screen, and the full 36 characters wrap the card.
 */
function ref(input: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of REFERENCE_KEYS) {
    const value = str(input[key]);
    if (value) return value;
  }
  for (const key of keys) {
    const value = str(input[key]);
    if (value) return value.length > 12 ? value.slice(0, 8) : value;
  }
  return null;
}

/**
 * ` ORD-1043`, or nothing at all.
 *
 * Returning the leading space here rather than at each call site is what lets
 * a template read as a sentence in both cases: "Cancel reservation ORD-3" and
 * "Cancel reservation" are both fine, "Cancel reservation " is not.
 */
function named(input: Record<string, unknown>, ...keys: string[]): string {
  const reference = ref(input, ...keys);
  return reference ? ` ${reference}` : '';
}

/** Collapse the double spaces left by an optional fragment coming back empty. */
function tidy(text: string): string {
  return text.replace(/\s{2,}/g, ' ').trim();
}

type Template = (
  input: Record<string, unknown>,
  ctx: ConsequenceContext,
) => string;

/* -------------------------------------------------------------------------- *
 * Templates
 * -------------------------------------------------------------------------- */

const TEMPLATES: Record<string, Template> = {
  /* --- the canonical destructive list ---------------------------------- */

  'delete-customer': (i) =>
    `Permanently delete customer${named(i, 'customerId')} and their contact details`,

  'send-campaign': (i) =>
    `Send campaign${named(i, 'campaignId')} to every customer in its segment — messages cannot be recalled`,

  'cancel-reservation': (i) => `Cancel reservation${named(i, 'reservationId')}`,

  'delete-reservation': (i) =>
    `Permanently delete reservation${named(i, 'reservationId')}`,

  'mark-waitlist-no-show': (i) =>
    `Mark waitlist entry${named(i, 'entryId', 'waitlistId')} as a no-show`,

  'delete-coupon': (i) =>
    `Permanently delete coupon${named(i, 'couponId')} — customers will stop being able to redeem it`,

  'close-cash-drawer': (i, c) =>
    i.closingBalance === undefined
      ? 'Close the cash drawer and end the session'
      : `Close the cash drawer with a counted balance of ${money(i.closingBalance, c.currency)}, ending the session`,

  'adjust-loyalty-points': (i) => {
    const points = Number(i.points);
    if (Number.isNaN(points)) {
      return `Adjust the loyalty balance for customer${named(i, 'customerId')}`;
    }
    return points < 0
      ? `Deduct ${Math.abs(points)} loyalty points from customer${named(i, 'customerId')}`
      : `Add ${points} loyalty points to customer${named(i, 'customerId')}`;
  },

  'redeem-loyalty-points': (i) =>
    Number(i.points) === 0
      ? `Remove the points from order${named(i, 'orderId')}`
      : `Pay ${num(i.points)} loyalty points on order${named(i, 'orderId')}`,

  'update-upi-settings': () =>
    'Change the UPI details this business collects payments through',

  'send-receipt': (i) =>
    `Send the receipt for payment${named(i, 'paymentId')} to the customer`,

  // The recipient number is deliberately not quoted back: this string is
  // persisted with the message, and a phone number in a transcript is
  // plaintext PII in a place the encrypted customer path never put it.
  'send-sms': () => 'Send an SMS to the customer — it cannot be recalled',

  'delete-review': (i) => `Permanently delete review${named(i, 'reviewId')}`,

  'cancel-purchase-order': (i) =>
    `Cancel purchase order${named(i, 'purchaseOrderId', 'poId')}`,

  'delete-franchise': (i) =>
    `Permanently delete franchise${named(i, 'franchiseId')} and unlink every location under it`,

  'approve-leave-request': (i) =>
    `Approve leave request${named(i, 'requestId', 'leaveRequestId')}`,

  'complete-onboarding': () =>
    'Mark onboarding complete and switch this business into live operation',

  /* --- the money path --------------------------------------------------- */

  'create-payment': (i, c) =>
    tidy(
      `Record a ${str(i.method) ?? ''} payment of ${money(i.amount, c.currency)} against order${named(i, 'orderId')}`,
    ),

  'create-order': (i) => {
    const items = Array.isArray(i.items) ? i.items.length : 0;
    const type = str(i.orderType)?.replace(/_/g, ' ') ?? '';
    return tidy(
      `Create a ${type} order with ${items} item${items === 1 ? '' : 's'}`,
    );
  },

  'update-order-status': (i) =>
    `Mark order${named(i, 'orderId')} as ${str(i.status) ?? 'a new status'}`,

  'add-order-items': (i) => {
    const items = Array.isArray(i.items) ? i.items.length : 0;
    return `Add ${items} item${items === 1 ? '' : 's'} to order${named(i, 'orderId')}, changing its total`;
  },

  'update-item-price': (i, c) =>
    `Change the price of menu item${named(i, 'itemId')} to ${money(i.price, c.currency)} for every future order`,

  'adjust-stock': (i) => {
    const type = str(i.type) ?? 'adjust';
    const verb =
      type === 'add'
        ? 'Add'
        : type === 'remove'
          ? 'Remove'
          : type === 'waste'
            ? 'Write off'
            : 'Adjust by';
    return `${verb} ${num(i.quantity)} of inventory item${named(i, 'itemId')}`;
  },

  'create-customer': (i) =>
    `Create a customer record for ${str(i.name) ?? 'a new customer'}`,

  'create-menu-item': (i, c) =>
    `Add "${str(i.name) ?? 'a new item'}" to the menu at ${money(i.price, c.currency)}`,

  'update-menu-item': (i) => `Update menu item${named(i, 'itemId')}`,

  'delete-customer-segment': (i) =>
    `Permanently delete customer segment${named(i, 'segmentId')}`,

  'delete-campaign': (i) =>
    `Permanently delete campaign${named(i, 'campaignId')}`,
};

/* -------------------------------------------------------------------------- *
 * Generic fallback
 * -------------------------------------------------------------------------- */

const VERB_PHRASES: Record<string, string> = {
  delete: 'Permanently delete',
  remove: 'Remove',
  cancel: 'Cancel',
  close: 'Close',
  void: 'Void',
  send: 'Send',
  create: 'Create',
  add: 'Add',
  update: 'Update',
  set: 'Set',
  adjust: 'Adjust',
  approve: 'Approve',
  reject: 'Reject',
  redeem: 'Redeem',
  process: 'Process',
  mark: 'Mark',
  assign: 'Assign',
  record: 'Record',
  complete: 'Complete',
  generate: 'Generate',
  toggle: 'Toggle',
  refresh: 'Refresh',
  seat: 'Seat',
  confirm: 'Confirm',
  apply: 'Apply',
  split: 'Split',
  merge: 'Merge',
  move: 'Move',
  import: 'Import',
};

/** Verbs whose effect is hard to walk back. */
const HIGH_SEVERITY_VERBS = new Set([
  'delete',
  'remove',
  'cancel',
  'send',
  'void',
  'close',
  'redeem',
  'refund',
]);

/** Input keys whose presence means real money is involved. */
const MONEY_KEYS = ['amount', 'price', 'total', 'refundAmount'];

function generic(
  name: string,
  input: Record<string, unknown>,
  ctx: ConsequenceContext,
): string {
  const tokens = name.split('-').filter(Boolean);
  const phrase = VERB_PHRASES[tokens[0]];

  // Without a known verb the tool name is the most honest thing available;
  // inventing a sentence around it would misrepresent what is about to run.
  const head = phrase
    ? `${phrase} ${tokens.slice(1).join(' ')}`.trim()
    : `Run ${name.replace(/-/g, ' ')}`;

  const details: string[] = [];
  const moneyKey = MONEY_KEYS.find((key) => input[key] !== undefined);
  if (moneyKey) details.push(money(input[moneyKey], ctx.currency));
  const status = str(input.status);
  if (status) details.push(`to ${status}`);

  const target = named(
    input,
    ...Object.keys(input).filter((key) => /Id$/.test(key)),
  );

  return details.length
    ? `${head}${target} — ${details.join(', ')}`
    : `${head}${target}`;
}

/* -------------------------------------------------------------------------- *
 * Entry point
 * -------------------------------------------------------------------------- */

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function severityOf(
  name: string,
  input: Record<string, unknown>,
): ConsequenceSeverity {
  if (DESTRUCTIVE_TOOL_NAMES.has(name)) return 'high';
  if (HIGH_SEVERITY_VERBS.has(name.split('-')[0])) return 'high';
  if (MONEY_KEYS.some((key) => input[key] !== undefined)) return 'high';
  return 'medium';
}

/**
 * Describe a pending tool call.
 *
 * Never throws and never returns an empty string: this runs inside the
 * approval gate, and a card with no consequence line is worse than the JSON it
 * replaced — it looks like the system has nothing to say about what it is
 * about to do.
 */
export function describeConsequence(
  toolName: string,
  input: unknown,
  ctx: ConsequenceContext = {},
): ToolConsequence {
  const name = normalizeToolName(toolName);
  const record = asRecord(input);
  const fallback = `Run ${name.replace(/-/g, ' ')}`;

  let text: string;
  try {
    const template = TEMPLATES[name];
    text = template ? template(record, ctx) : generic(name, record, ctx);
  } catch {
    text = fallback;
  }

  return {
    text: tidy(text) || fallback,
    severity: severityOf(name, record),
  };
}
