/**
 * Canonical list of destructive MCP tools.
 *
 * Source of truth for two independent consumers:
 *  - `destructive-gating.spec.ts`, which pins that each is unregistered unless
 *    the key carries the explicit `destructive` scope.
 *  - The AI assistant's approval gate, which pauses these for human
 *    confirmation before running.
 *
 * Keeping one list means a tool added here is gated in both places at once.
 * An audit found the assistant had been matching tool names against a pattern
 * list instead, which silently missed 9 of these — including `send-sms`,
 * `send-campaign` and `update-upi-settings`.
 */
export interface DestructiveToolCase {
  tool: string;
  scope: string;
  permission: string;
}

export const DESTRUCTIVE_TOOL_CASES: DestructiveToolCase[] = [
  {
    tool: 'delete-customer',
    scope: 'customers',
    permission: 'customers:export',
  },
  {
    tool: 'delete-customer-segment',
    scope: 'campaigns',
    permission: 'campaigns:manage',
  },
  {
    tool: 'send-campaign',
    scope: 'campaigns',
    permission: 'campaigns:manage',
  },
  {
    tool: 'delete-campaign',
    scope: 'campaigns',
    permission: 'campaigns:manage',
  },
  {
    tool: 'cancel-reservation',
    scope: 'reservations',
    permission: 'scheduling:update',
  },
  {
    tool: 'delete-reservation',
    scope: 'reservations',
    permission: 'scheduling:delete',
  },
  {
    tool: 'mark-waitlist-no-show',
    scope: 'waitlist',
    permission: 'scheduling:update',
  },
  { tool: 'delete-coupon', scope: 'coupons', permission: 'coupons:manage' },
  {
    tool: 'close-cash-drawer',
    scope: 'cash-drawer',
    permission: 'billing:process_payment',
  },
  {
    tool: 'adjust-loyalty-points',
    scope: 'loyalty',
    permission: 'loyalty:manage',
  },
  {
    tool: 'redeem-loyalty-points',
    scope: 'loyalty',
    permission: 'loyalty:redeem',
  },
  {
    tool: 'configure-loyalty-tiers',
    scope: 'loyalty',
    permission: 'loyalty:manage',
  },
  {
    tool: 'update-upi-settings',
    scope: 'qr',
    permission: 'business:manage_settings',
  },
  {
    tool: 'send-receipt',
    scope: 'receipts',
    permission: 'billing:create_invoice',
  },
  // `send-sms` was here; the tool is removed at launch (BE-CUS-16).
  // `delete-review` was here; removed in CX8 (reviews are hidden with a
  // listed reason by a person, never deleted by the business).
  {
    tool: 'cancel-purchase-order',
    scope: 'purchase-orders',
    permission: 'inventory:update',
  },
  {
    tool: 'delete-franchise',
    scope: 'franchise',
    permission: 'franchise:delete',
  },
  {
    tool: 'approve-leave-request',
    scope: 'staff-schedule',
    permission: 'staff:manage',
  },
  {
    tool: 'complete-onboarding',
    scope: 'onboarding',
    permission: 'business:manage_settings',
  },
];

/** Just the names, for callers that only need to ask "is this destructive?". */
export const DESTRUCTIVE_TOOL_NAMES: ReadonlySet<string> = new Set(
  DESTRUCTIVE_TOOL_CASES.map((c) => c.tool),
);

/* -------------------------------------------------------------------------- *
 * Approval classification
 *
 * The list above answers a narrower question — which tools the MCP server hides
 * behind the `destructive` scope. The assistant needs a different one: which
 * tool calls must pause for a human before they run.
 *
 * Those were the same question until an audit counted them. Of 204 registered
 * tools, 68 mutate state; the list above covers 17 and the old heuristic
 * patterns caught 8 more. That left 43 mutations executing unattended,
 * including `create-payment`, `create-order`, `update-item-price`,
 * `update-order-status`, `update-tax-settings` and `send-push` — while the
 * system prompt told the operator that "cancelling orders, issuing refunds,
 * deleting records and similar actions will pause for your explicit approval".
 *
 * The bug was the polarity. Enumerating dangerous things means every tool
 * anyone adds is safe by omission, and 204 tools is far past the point where
 * anyone remembers to classify a new one. So the rule is inverted below:
 * a call pauses unless it is recognisably a read or explicitly allowlisted.
 * -------------------------------------------------------------------------- */

/**
 * Verb prefixes that only ever read.
 *
 * Derived by enumerating every registered tool name, not guessed — `check-`,
 * `calculate-`, `estimate-`, `preview-`, `validate-` and `detect-` each front a
 * real family of read-only tools (`check-plan-feature-access`,
 * `estimate-wait-time`, `preview-customer-segment`, `detect-shift-conflicts`).
 *
 * `download-` and `export-` produce a file from existing data and commit
 * nothing; note that `create-accounting-export` does persist a record and is
 * deliberately *not* covered here.
 */
export const READ_ONLY_VERB_PREFIXES = [
  'list-',
  'get-',
  'search-',
  'find-',
  'view-',
  'check-',
  'calculate-',
  'estimate-',
  'preview-',
  'validate-',
  'detect-',
  'download-',
  'export-',
] as const;

/**
 * Reads whose names don't fit the prefix scheme.
 *
 * Kept separate from the mutation allowlist below because these are not
 * mutations at all — filing them there would misrepresent what they do to the
 * next person tuning this.
 */
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'global-search',
]);

/**
 * Mutations that deliberately do not pause.
 *
 * This is the tuning knob, and it is meant to stay short. Each entry has to
 * clear the same bar: it commits no money, destroys no record, sends nothing to
 * a customer, and is trivially reversible by the operator who ran it. Most are
 * high-frequency front-of-house actions where a confirmation dialog on every
 * call would train people to click through approvals without reading them —
 * which would cost more safety than it buys.
 */
export const SAFE_MUTATION_ALLOWLIST: ReadonlySet<string> = new Set([
  // Front-of-house flow. Run dozens of times per shift; all reversible.
  'add-to-waitlist',
  'seat-waitlist-customer',
  'seat-reservation',
  'confirm-reservation',
  'toggle-item-availability',
  // Housekeeping with no downstream side-effect.
  'dismiss-announcement',
  'refresh-customer-segment',
  'update-onboarding-state',
  'create-shift-template',
  // Code and QR generation. Idempotent in effect; nothing is charged or sent.
  'generate-table-qr',
  'generate-all-table-qrs',
  'generate-payment-qr',
  // (`generate-invoice-number` was here; it burnt invoice numbers and is now
  // the read-only `preview-next-invoice-number`.)
  'generate-loyalty-referral-code',
]);

/** Hyphens and underscores are interchangeable across tool naming styles. */
export function normalizeToolName(name: string): string {
  return name.toLowerCase().replace(/_/g, '-');
}

/** True for tools that only read: the read prefixes plus the named reads. */
export function isReadOnlyToolName(toolName: string): boolean {
  const name = normalizeToolName(toolName);
  return (
    READ_ONLY_VERB_PREFIXES.some((p) => name.startsWith(p)) ||
    READ_ONLY_TOOL_NAMES.has(name)
  );
}

/**
 * Whether a tool call must pause for human approval.
 *
 * Order matters. The canonical destructive list wins outright, so the assistant
 * and the MCP server's `destructive` scope can never disagree about them.
 * Otherwise: reads pass, the allowlist passes, and everything else — including
 * any tool added tomorrow under a name nobody here anticipated — pauses.
 */
export function requiresApproval(toolName: string): boolean {
  const name = normalizeToolName(toolName);

  if (DESTRUCTIVE_TOOL_NAMES.has(name)) return true;
  if (READ_ONLY_VERB_PREFIXES.some((p) => name.startsWith(p))) return false;
  if (READ_ONLY_TOOL_NAMES.has(name)) return false;
  if (SAFE_MUTATION_ALLOWLIST.has(name)) return false;

  return true;
}

/* -------------------------------------------------------------------------- *
 * MCP money writes (BE-KEY-09)
 *
 * MCP has no human in the loop, so the assistant's approval gate can't help
 * it. A key reaches a state-changing tool only with a write permission in that
 * tool's scope (`scopeHasWriteAccess`), and the tools below — the ones that
 * take or move money, void a sale, or change what something costs — also need
 * the key to carry `destructive`, which only an owner can grant.
 *
 * Tools already in `DESTRUCTIVE_TOOL_CASES` (refund-like and delete tools)
 * register behind `canDestruct()` on their own and aren't repeated here.
 * -------------------------------------------------------------------------- */
export const MCP_MONEY_TOOL_NAMES: ReadonlySet<string> = new Set([
  // Payments and cash
  'create-payment',
  'open-cash-drawer',
  'record-cash-drawer-transaction',
  // Voids and order outcomes (cancel is a void; complete closes the bill)
  'update-order-status',
  // Prices, discounts, tax (a new item sets a price; a delivery zone sets
  // the fee and minimum every order in it pays)
  'update-item-price',
  'update-menu-item',
  'create-menu-item',
  'create-delivery-zone',
  'update-delivery-zone',
  'create-coupon',
  'update-coupon',
  'update-tax-settings',
  // Loyalty value
  'create-loyalty-promotion',
  'update-loyalty-settings',
  'process-loyalty-referral',
  // Spend, payables and stock value
  'create-expense',
  'create-purchase-order',
  'receive-purchase-order-items',
]);

/** True for tools an MCP key may run only with `destructive` (BE-KEY-09). */
export function isMcpMoneyTool(toolName: string): boolean {
  return MCP_MONEY_TOOL_NAMES.has(normalizeToolName(toolName));
}
