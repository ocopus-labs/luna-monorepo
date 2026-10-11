import type { AgentMessage, AgentPart } from './model';

/**
 * Reading an assistant turn's parts (agent contract §1, §6): tool calls and
 * their states, the server's consequence lines, approval answers, text.
 * Pure and framework-free so the thread and the views agree on one reading.
 */

export type ToolPartState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-denied'
  | 'output-error';

export interface ToolCallView {
  toolCallId: string;
  /** The tool that runs; for a routed `invoke_tool` call, the inner tool. */
  toolName: string;
  state: ToolPartState;
  input: unknown;
  output: unknown;
  errorText: string | null;
  approvalId: string | null;
  approved: boolean | null;
}

export interface ConsequenceView {
  toolCallId: string;
  toolName: string;
  text: string;
  severity: 'high' | 'medium';
}

const ROUTER_TOOLS = new Set(['invoke_tool', 'search_tools']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isToolPart(part: AgentPart): boolean {
  return part.type === 'dynamic-tool' || part.type.startsWith('tool-');
}

export function toolCallOf(part: AgentPart): ToolCallView | null {
  if (!isToolPart(part) || typeof part.toolCallId !== 'string') return null;
  let name =
    typeof part.toolName === 'string' && part.toolName
      ? part.toolName
      : part.type.startsWith('tool-')
        ? part.type.slice(5)
        : 'tool';
  let input: unknown = part.input;
  if (name === 'invoke_tool' && isRecord(part.input) && typeof part.input.name === 'string') {
    name = part.input.name;
    input = isRecord(part.input.arguments) ? part.input.arguments : {};
  }
  const approval = isRecord(part.approval) ? part.approval : null;
  return {
    toolCallId: part.toolCallId,
    toolName: name,
    state: (typeof part.state === 'string' ? part.state : 'input-available') as ToolPartState,
    input,
    output: part.output,
    errorText: typeof part.errorText === 'string' ? part.errorText : null,
    approvalId: approval && typeof approval.id === 'string' ? approval.id : null,
    approved: approval && typeof approval.approved === 'boolean' ? approval.approved : null,
  };
}

/** Tool calls in a message, excluding the router's own `search_tools`. */
export function toolCalls(message: AgentMessage): ToolCallView[] {
  return message.parts
    .map(toolCallOf)
    .filter((c): c is ToolCallView => c !== null && c.toolName !== 'search_tools');
}

export function consequences(message: AgentMessage): Map<string, ConsequenceView> {
  const map = new Map<string, ConsequenceView>();
  for (const part of message.parts) {
    if (part.type !== 'data-consequence' || !isRecord(part.data)) continue;
    const d = part.data;
    if (typeof d.toolCallId !== 'string' || typeof d.text !== 'string') continue;
    map.set(d.toolCallId, {
      toolCallId: d.toolCallId,
      toolName: typeof d.toolName === 'string' ? d.toolName : '',
      text: d.text,
      severity: d.severity === 'high' ? 'high' : 'medium',
    });
  }
  return map;
}

/** `data-approval` parts: when each answer was recorded (v1.7). */
export function approvalAnswers(
  message: AgentMessage,
): Map<string, { approved: boolean; answeredAt: string | null }> {
  const map = new Map<string, { approved: boolean; answeredAt: string | null }>();
  for (const part of message.parts) {
    if (part.type !== 'data-approval' || !isRecord(part.data)) continue;
    const d = part.data;
    if (typeof d.toolCallId !== 'string') continue;
    map.set(d.toolCallId, {
      approved: d.approved === true,
      answeredAt: typeof d.answeredAt === 'string' ? d.answeredAt : null,
    });
  }
  return map;
}

/** Calls in this message still waiting for an answer. */
export function pendingApprovals(message: AgentMessage): ToolCallView[] {
  return toolCalls(message).filter((c) => c.state === 'approval-requested');
}

export function messageText(message: AgentMessage): string {
  return message.parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n\n')
    .trim();
}

const READ_PREFIXES = [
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
];

/** Mirrors the server's read-only rule (`mcp/destructive-tools.ts`). */
export function isReadOnlyTool(name: string): boolean {
  const n = name.toLowerCase().replace(/_/g, '-');
  return ROUTER_TOOLS.has(name) || n === 'global-search' || READ_PREFIXES.some((p) => n.startsWith(p));
}

/** True when a turn ran a tool that changes data (AI-FR-24: refresh other screens). */
export function ranWriteTool(message: AgentMessage): boolean {
  return toolCalls(message).some((c) => c.state === 'output-available' && !isReadOnlyTool(c.toolName));
}

// ── Labels (restaurant vocabulary, assistant brief §5.3) ─────────────────

const VERBS: Record<string, string> = {
  list: 'Read',
  get: 'Read',
  find: 'Find',
  search: 'Search',
  view: 'Read',
  check: 'Check',
  calculate: 'Work out',
  estimate: 'Estimate',
  preview: 'Preview',
  validate: 'Check',
  detect: 'Check',
  create: 'Create',
  add: 'Add',
  update: 'Update',
  delete: 'Delete',
  remove: 'Remove',
  cancel: 'Cancel',
  refund: 'Refund',
  assign: 'Assign',
  toggle: 'Switch',
  generate: 'Generate',
  seat: 'Seat',
  confirm: 'Confirm',
  send: 'Send',
  export: 'Export',
  download: 'Download',
};

const RESOURCES: [RegExp, string][] = [
  [/order/, 'Orders'],
  [/menu|categor|modifier|item-review|item/, 'Menu'],
  [/table|qr/, 'Tables'],
  [/inventory|stock|purchase-order|supplier/, 'Inventory'],
  [/customer/, 'Customers'],
  [/payment|receipt|invoice/, 'Payments'],
  [/reservation/, 'Reservations'],
  [/waitlist|wait-time/, 'Waitlist'],
  [/deliver|driver|zone/, 'Delivery'],
  [/kitchen|station/, 'Kitchen'],
  [/loyalty/, 'Loyalty'],
  [/coupon/, 'Coupons'],
  [/campaign/, 'Campaigns'],
  [/expense/, 'Expenses'],
  [/cash-drawer/, 'Cash drawer'],
  [/staff|team|shift|schedule|leave/, 'Team'],
  [/review/, 'Reviews'],
  [/tax|gst|einvoice/, 'Tax'],
  [/sales|revenue|analytics|dashboard|peak|trend|top-selling/, 'Reports'],
  [/search/, 'Search'],
];

export function toolResource(name: string): string | undefined {
  const n = name.toLowerCase().replace(/_/g, '-');
  return RESOURCES.find(([re]) => re.test(n))?.[1];
}

/** "get-low-stock-alerts" → "Read low stock alerts". */
export function toolLabel(name: string): string {
  if (name === 'search_tools') return 'Search the tools';
  const words = name.toLowerCase().replace(/_/g, '-').split('-').filter(Boolean);
  if (words.length === 0) return 'Run a tool';
  const verb = VERBS[words[0] ?? ''];
  const rest = (verb ? words.slice(1) : words).join(' ');
  if (!verb) return rest.charAt(0).toUpperCase() + rest.slice(1);
  return rest ? `${verb} ${rest}` : verb;
}

/** The running-step phrasing: "Reading low stock alerts". */
export function toolProgressLabel(name: string): string {
  const label = toolLabel(name);
  const [verb, ...rest] = label.split(' ');
  const ing: Record<string, string> = {
    Read: 'Reading',
    Find: 'Finding',
    Search: 'Searching',
    Check: 'Checking',
    Create: 'Creating',
    Add: 'Adding',
    Update: 'Updating',
    Delete: 'Deleting',
    Remove: 'Removing',
    Cancel: 'Cancelling',
    Refund: 'Refunding',
    Estimate: 'Estimating',
    Preview: 'Previewing',
    Generate: 'Generating',
  };
  const progressive = verb ? ing[verb] : undefined;
  return progressive ? [progressive, ...rest].join(' ') : label;
}
