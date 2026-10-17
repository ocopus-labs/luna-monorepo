import { ApiError } from '@ocopus/contract';
import { isErrorCode, type ErrorCode } from '@ocopus/domain/browser';

/**
 * Per-code error handling (PRD 00 §7). Precedence (§7.1): (1) a registered
 * handler for `code`; (2) the server `message` for any 4xx that has one;
 * (3) a status sentence, only for network, timeout and 5xx. Server messages
 * are never replaced by generic copy.
 */

export type ErrorKind =
  | 'business-suspended'
  | 'business-deleted'
  | 'no-access'
  | 'franchise-inactive'
  | 'forbidden'
  | 'feature-disabled'
  | 'plan-required'
  | 'grace-readonly'
  | 'rate-limited'
  | 'inline'
  | 'payment-blocked'
  | 'pending'
  | 'session-expired'
  | 'not-found'
  | 'conflict'
  | 'validation'
  | 'server'
  | 'network';

export interface ErrorHandler {
  readonly kind: ErrorKind;
  /** Copy that replaces the server message; omit to show the server message. */
  readonly message?: string;
}

/** §7.2. Codes owned by area PRDs (assistant, customer auth) are merged in by callers. */
export const ERROR_HANDLERS = {
  BUSINESS_SUSPENDED: { kind: 'business-suspended' },
  BUSINESS_DELETED: { kind: 'business-deleted' },
  BUSINESS_NOT_FOUND: { kind: 'no-access' },
  TEAM_SELF_EDIT: { kind: 'inline', message: "You can't change your own role or access" },
  TEAM_TARGET_SENIOR: {
    kind: 'inline',
    message: 'Only someone more senior can change this member',
  },
  TEAM_OWNER_REQUIRED: { kind: 'inline', message: 'Only an owner can change managers or owners' },
  TEAM_ROLE_ESCALATION: { kind: 'inline' },
  TEAM_PERMISSION_ESCALATION: { kind: 'inline' },
  TEAM_FRANCHISE_OUTRANKS: {
    kind: 'inline',
    message: 'This person is a franchise owner; manage them in the franchise',
  },
  LAST_OWNER: { kind: 'inline', message: 'Add or promote another owner first' },
  // Team (PRD 11, team-brief §5, §6). Shown where the action was taken.
  TEAM_OWNER_FIXED: {
    kind: 'inline',
    message: 'An owner has every permission. Change their role to narrow it',
  },
  TEAM_NO_MEMBERSHIP: { kind: 'inline' },
  TEAM_ALREADY_MEMBER: { kind: 'inline', message: 'Already on the team' },
  TEAM_INVITATION_EXISTS: {
    kind: 'inline',
    message: 'Already invited. Resend the invitation from Pending invites',
  },
  PLAN_LIMIT_REACHED: { kind: 'plan-required' },
  INVITATION_NOT_FOUND: { kind: 'not-found' },
  INVITATION_EXPIRED: { kind: 'inline' },
  INVITATION_CANCELLED: { kind: 'inline' },
  INVITATION_ACCEPTED: { kind: 'conflict' },
  INVITATION_NOT_PENDING: { kind: 'conflict' },
  INVITATION_EMAIL_MISMATCH: { kind: 'inline' },
  INVITATION_EMAIL_UNVERIFIED: { kind: 'inline' },
  SHIFT_ALREADY_OPEN: { kind: 'conflict', message: "You're already clocked in" },
  NO_OPEN_SHIFT: { kind: 'conflict', message: "You're not clocked in" },
  CLOCK_SELF_CORRECTION: { kind: 'inline' },
  CLOCK_CORRECTION_INVALID: { kind: 'validation' },
  CLOCK_SHIFT_OPEN: { kind: 'inline' },
  MANAGER_PIN_WEAK: { kind: 'validation', message: 'Choose a less predictable PIN' },
  // Rota and leave (phase C).
  SHIFT_MEMBER_INVALID: { kind: 'inline' },
  SHIFT_CONFLICT: { kind: 'conflict' },
  SHIFT_ZERO_LENGTH: { kind: 'validation', message: 'A shift needs a start and an end' },
  SHIFT_BREAK_TOO_LONG: { kind: 'validation' },
  SHIFT_NOT_EDITABLE: { kind: 'conflict' },
  LEAVE_NOT_PENDING: { kind: 'conflict' },
  LEAVE_SELF_APPROVAL: { kind: 'inline', message: "You can't approve your own leave" },
  LAST_FRANCHISE_OWNER: { kind: 'inline', message: 'Add or promote another owner first' },
  FOUNDING_OWNER_REQUIRED: { kind: 'inline', message: 'Only the founding owner can do this' },
  FOUNDING_OWNER_PROTECTED: {
    kind: 'inline',
    message: "The founding owner can't be removed or demoted",
  },
  FRANCHISE_INACTIVE: { kind: 'franchise-inactive' },
  // API keys (BE-KEY-03/14). Shown in the create dialog where it happened.
  API_KEY_LIMIT_REACHED: { kind: 'inline' },
  API_KEY_SCOPE_NOT_GRANTABLE: { kind: 'inline' },
  API_KEY_EXPIRY_INVALID: { kind: 'validation' },
  API_KEY_NOT_FOUND: { kind: 'not-found' },
  PLAN_FEATURE_REQUIRED: { kind: 'plan-required' },
  // A feature that is on but this business's plan doesn't grant (D7).
  FEATURE_NOT_IN_PLAN: { kind: 'plan-required' },
  // Per-business billing (platform-admin brief §12.1).
  ENDPOINT_RETIRED: { kind: 'not-found' },
  BILLING_PROVIDER_ERROR: {
    kind: 'server',
    message: "The payment provider didn't respond. Nothing changed; try again in a minute.",
  },
  PAYMENT_PAST_DUE: { kind: 'payment-blocked' },
  CHECKOUT_IN_PROGRESS: { kind: 'pending' },
  ALREADY_SUBSCRIBED: { kind: 'conflict' },
  NOT_BILLING_PAYER: { kind: 'forbidden' },
  // Inventory (inventory-brief §7). Shown where the action was taken; the
  // server message names the item, unit or reason.
  ITEM_OUT_OF_STOCK: { kind: 'conflict' },
  UNIT_INCOMPATIBLE: { kind: 'validation' },
  UNIT_FAMILY_LOCKED: { kind: 'inline' },
  RECIPE_INGREDIENT_INVALID: { kind: 'validation' },
  RECIPE_OPTION_INVALID: { kind: 'validation' },
  INVENTORY_ITEM_INVALID: { kind: 'validation' },
  STOCK_ACTION_NOT_ALLOWED: { kind: 'inline' },
  REASON_REQUIRED: { kind: 'validation' },
  STOCK_WOULD_GO_NEGATIVE: { kind: 'inline' },
  STOCK_UNTRACKED: { kind: 'inline' },
  RECEIVE_DUPLICATE_LINE: { kind: 'validation' },
  PO_STATUS_CHANGED: { kind: 'conflict' },
  // Purchasing (inventory-brief §5.7): the server message names the line.
  SUPPLIER_NAME_TAKEN: { kind: 'conflict' },
  SUPPLIER_HAS_PURCHASE_ORDERS: { kind: 'conflict' },
  SUPPLIER_INVALID: { kind: 'validation' },
  PO_SUPPLIER_REQUIRED: { kind: 'validation' },
  PO_DATES_INVALID: { kind: 'validation' },
  PO_NOT_RECEIVABLE: { kind: 'conflict' },
  RECEIVE_LINE_CLOSED: { kind: 'conflict' },
  RECEIVE_LINE_INVALID: { kind: 'validation' },
  RECEIVE_OVER_TOLERANCE: { kind: 'validation' },
  RECEIVE_REASON_REQUIRED: { kind: 'validation' },
  FEATURE_DISABLED: { kind: 'feature-disabled' },
  FEATURE_GRACE_READONLY: { kind: 'grace-readonly' },
  RATE_LIMITED: { kind: 'rate-limited' },
  // Account area (PRD 01 §5.6, BE-12/BE-CAT-02). The deletion block renders
  // its own list from `details`; the server message is the fallback.
  ACCOUNT_OWNS_BUSINESSES: { kind: 'conflict' },
  IMAGE_TOO_LARGE: { kind: 'validation', message: 'Choose an image of 5 MB or less.' },
  IMAGE_TYPE_NOT_ALLOWED: { kind: 'validation', message: 'Choose a JPEG, PNG or WebP image.' },
  IMAGE_REQUIRED: { kind: 'validation', message: 'Choose an image to upload.' },
  OTP_RATE_LIMITED: { kind: 'rate-limited' },
  PAID_ORDER_EDIT_REQUIRES_MANAGER: { kind: 'inline', message: 'A manager must edit a paid order' },
  DISCOUNT_REQUIRES_MANAGER: { kind: 'inline', message: 'Discount needs a manager' },
  ORDER_HAS_PAYMENTS: {
    kind: 'inline',
    message: 'This order has payments; refund or void them first',
  },
  REFUND_REQUIRED: { kind: 'inline', message: 'Refund the excess first' },
  REFUND_IN_PROGRESS: { kind: 'pending', message: 'A refund is already running' },
  // Finance phase A (finance-brief §5.6). Shown where the action was taken.
  DRAWER_ALREADY_OPEN: { kind: 'conflict', message: 'Someone already opened the drawer' },
  DRAWER_NOT_OPEN: { kind: 'conflict', message: 'Someone else closed this drawer' },
  DRAWER_COUNT_MISMATCH: { kind: 'inline' },
  DRAWER_NOTE_REQUIRED: {
    kind: 'inline',
    message: 'Say what happened: the count is off by enough to need a note',
  },
  FINANCE_RANGE_INVALID: { kind: 'inline' },
  EXPORT_TOO_LARGE: { kind: 'inline' },
  TAX_NOT_ENABLED: { kind: 'inline', message: 'Tax is turned off for this business' },
  GST_NOT_ENABLED: { kind: 'inline', message: 'GST is for GST-registered businesses' },
  ACCOUNTING_PROVIDER_UNSUPPORTED: { kind: 'inline' },
  ACCOUNTING_EXPORT_NOT_READY: {
    kind: 'conflict',
    message: 'This export isn’t ready yet. Wait for it, or generate it again',
  },
  ACCOUNTING_EXPORT_FAILED: { kind: 'server' },
  PDF_RENDER_FAILED: { kind: 'server' },
  EXPENSE_SELF_APPROVAL: {
    kind: 'inline',
    message: 'Someone else needs to approve expenses you added or edited',
  },
  EXPENSE_STATUS_CHANGED: {
    kind: 'conflict',
    message: 'This expense changed since you opened it. Reload and try again',
  },
  EXPENSE_NOT_DELETABLE: {
    kind: 'inline',
    message: 'Approved and paid expenses are in the books and can’t be deleted',
  },
  EXPENSE_RECURRING_INVALID: { kind: 'inline' },
  EXPENSE_CATEGORY_INACTIVE: {
    kind: 'inline',
    message: 'That category is hidden. Pick another one',
  },
  GATEWAY_REFUND_PENDING: { kind: 'pending', message: 'Refund submitted, awaiting the gateway' },
  GATEWAY_REFUND_FAILED: { kind: 'inline' },
  PAYMENT_NOT_APPLIED: { kind: 'payment-blocked' },
  PAYMENTS_UNAVAILABLE: { kind: 'payment-blocked' },
  GATEWAY_METHOD_NOT_MANUAL: {
    kind: 'inline',
    message: 'This method must be paid through the gateway',
  },
  // No platform fallback (BE-RZP-20): the business hasn't connected its own
  // gateway. Plain words for staff; owner surfaces add the Settings link.
  GATEWAY_NOT_CONFIGURED: {
    kind: 'payment-blocked',
    message: "Online payment isn't set up for this business",
  },
  PHONE_VERIFICATION_REQUIRED: { kind: 'inline' },
  AGE_CONFIRMATION_REQUIRED: {
    kind: 'inline',
    message: 'Confirm you are 18 or older to use your account',
  },
  UNDER_MINIMUM_AGE: {
    kind: 'inline',
    message: 'Accounts are for people aged 18 or older',
  },
  NOTICE_VERSION_STALE: {
    kind: 'inline',
    message: 'The privacy notice was just updated. Read it again, then continue',
  },
  INVALID_ORIGIN: { kind: 'inline', message: "This store can't be reached from this address" },
  UNAUTHENTICATED: { kind: 'session-expired' },
  FORBIDDEN: { kind: 'forbidden' },
  NOT_FOUND: { kind: 'not-found' },
} as const satisfies Partial<Record<ErrorCode, ErrorHandler>>;

export type HandledErrorCode = keyof typeof ERROR_HANDLERS;

export interface PresentedError {
  readonly kind: ErrorKind;
  readonly message: string;
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;
}

/** Default wait when a 429 carries no `Retry-After` (§7.2). */
export const DEFAULT_RETRY_AFTER_SECONDS = 30;

export const STATUS_SENTENCES = {
  network: "Can't reach the server. Check your connection and try again.",
  timeout: 'The server took too long to respond. Try again.',
  server: 'Something went wrong on our side. Try again.',
} as const;

function kindForStatus(status: number): ErrorKind {
  if (status === 401) return 'session-expired';
  if (status === 403) return 'forbidden'; // a codeless 403 is reason `role` (GAPS-20)
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate-limited';
  return 'validation';
}

function isTimeout(err: ApiError): boolean {
  const cause = (err as { cause?: unknown }).cause;
  return (
    !!cause && typeof cause === 'object' && (cause as { name?: string }).name === 'TimeoutError'
  );
}

export function toPresentedError(
  error: unknown,
  handlers: Readonly<Partial<Record<string, ErrorHandler>>> = ERROR_HANDLERS,
): PresentedError {
  if (!(error instanceof ApiError)) {
    return { kind: 'network', status: 0, message: STATUS_SENTENCES.network };
  }
  const handler = error.code ? handlers[error.code] : undefined;
  const rateLimited = error.status === 429 || handler?.kind === 'rate-limited';
  const retryAfterSeconds = rateLimited
    ? (error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS)
    : error.retryAfterSeconds;
  const base = {
    status: error.status,
    ...(error.code ? { code: error.code } : {}),
    ...(error.details !== undefined ? { details: error.details } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };

  if (handler) return { ...base, kind: handler.kind, message: handler.message ?? error.message };
  if (error.status === 0) {
    return {
      ...base,
      kind: 'network',
      message: isTimeout(error) ? STATUS_SENTENCES.timeout : STATUS_SENTENCES.network,
    };
  }
  if (error.status >= 500) return { ...base, kind: 'server', message: STATUS_SENTENCES.server };
  return { ...base, kind: kindForStatus(error.status), message: error.message };
}

/** Every code with a registered handler; asserted against the registry in tests. */
export const HANDLED_ERROR_CODES: readonly ErrorCode[] =
  Object.keys(ERROR_HANDLERS).filter(isErrorCode);
