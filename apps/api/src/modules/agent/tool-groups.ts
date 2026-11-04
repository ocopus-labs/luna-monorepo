/**
 * Which tools a turn is sent (assistant optimisation, 2026-11-04).
 *
 * The role's surface is 40–110 tools. Sending 48 of them on every request
 * cost ~10k input tokens before the question was read, and tool choice gets
 * worse as the list grows. Instead each turn gets the tools of the domains
 * it is about, picked by a keyword router over the operator's last messages
 * (English, Hindi, Marathi and the usual Hinglish), capped at
 * `MAX_ROUTED_TOOLS`. Everything else stays one `search_tools` away, and
 * every tool stays *executable* (the chat service passes the whole surface
 * and narrows with `activeTools`), so a routed miss costs a search, not a
 * refusal.
 *
 * Deterministic: the same question always gets the same tools in the same
 * order (group order, then registration order), so a provider that caches
 * prompt prefixes sees a stable prefix for repeated intents.
 *
 * Import-free, so Jest can load it.
 */

export type ToolGroup =
  | 'sales'
  | 'orders'
  | 'catalog'
  | 'stock'
  | 'payments'
  | 'tax'
  | 'expenses'
  | 'cash'
  | 'customers'
  | 'staff'
  | 'account';

/** Group order: also the order tools are sent in. */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  'sales',
  'orders',
  'catalog',
  'stock',
  'payments',
  'tax',
  'expenses',
  'cash',
  'customers',
  'staff',
  'account',
];

/** Direct tools per request, router tools included. */
export const MAX_ROUTED_TOOLS = 20;

/** Always sent when the role has them: the cheapest answer to "how are we doing". */
const ALWAYS = ['get-dashboard-stats', 'global-search'];

/** Tool name → group. First match wins; order matters. */
const NAME_RULES: readonly [RegExp, ToolGroup][] = [
  [/purchase-order|reorder|supplier|vendor/, 'stock'],
  [/inventory|stock|wastage|variance|ingredient|recipe/, 'stock'],
  [/gst|tax|einvoice|invoice-number|accounting|e-way|ewb/, 'tax'],
  [/expense/, 'expenses'],
  [/cash-drawer|drawer/, 'cash'],
  [/payment|upi|refund|receipt|settle/, 'payments'],
  [/dashboard|sales|revenue|top-selling|peak|trend|analytics|report/, 'sales'],
  [/loyalty|customer|review|coupon|campaign|referral/, 'customers'],
  [/team|staff|shift|schedule|attendance|roster|member/, 'staff'],
  [/menu|item|categor|price|product|variant|modifier/, 'catalog'],
  [
    /order|table|kitchen|kot|reservation|waitlist|delivery|booking|appointment/,
    'orders',
  ],
  [
    /subscription|plan|limit|notification|push|announcement|onboarding|business/,
    'account',
  ],
];

export function groupOf(toolName: string): ToolGroup | null {
  const name = toolName.toLowerCase();
  for (const [re, group] of NAME_RULES) if (re.test(name)) return group;
  return null;
}

/**
 * Words that put a question in a group. Matched on word starts, case-
 * insensitive; Devanagari terms as substrings (no word boundary there).
 */
const INTENT: Readonly<
  Record<ToolGroup, { words: string[]; deva?: string[] }>
> = {
  sales: {
    words: [
      'sale',
      'sold',
      'sell',
      'revenue',
      'turnover',
      'earn',
      'income',
      'business',
      'top',
      'best',
      'popular',
      'peak',
      'busiest',
      'busy',
      'hour',
      'trend',
      'compare',
      'vs',
      'versus',
      'week',
      'month',
      'today',
      'yesterday',
      'average',
      'aov',
      'growth',
      'performance',
      'dhanda',
      'bikri',
      'kamai',
      'how are we',
      'how did we',
      'report',
      'summary',
      'figures',
      'numbers',
    ],
    deva: ['बिक्री', 'विक्री', 'कमाई', 'धंधा', 'व्यवसाय', 'आज', 'कल'],
  },
  orders: {
    words: [
      'order',
      'kot',
      'table',
      'kitchen',
      'open',
      'pending',
      'running',
      'dine',
      'takeaway',
      'parcel',
      'delivery',
      'reservation',
      'booking',
      'waitlist',
      'occupied',
      'cancel',
      'void',
      'appointment',
    ],
    deva: ['ऑर्डर', 'टेबल', 'आर्डर'],
  },
  catalog: {
    words: [
      'menu',
      'item',
      'dish',
      'product',
      'price',
      'category',
      'available',
      'unavailable',
      'sku',
      'variant',
      'size',
      'colour',
      'color',
      'mrp',
      'catalog',
      'catalogue',
      'paneer',
      'shirt',
      'saree',
      'kurta',
    ],
    deva: ['मेनू', 'आइटम', 'किंमत', 'कीमत', 'दाम'],
  },
  stock: {
    words: [
      'stock',
      'inventory',
      'low',
      'reorder',
      'purchase',
      'po',
      'supplier',
      'vendor',
      'wastage',
      'waste',
      'ingredient',
      'count',
      'receive',
      'goods',
      'maal',
      'raw material',
    ],
    deva: ['स्टॉक', 'माल', 'साठा'],
  },
  payments: {
    words: [
      'pay',
      'paid',
      'payment',
      'upi',
      'card',
      'cash',
      'refund',
      'receivable',
      'owe',
      'owes',
      'due',
      'dues',
      'credit',
      'udhar',
      'udhaar',
      'outstanding',
      'unpaid',
      'collect',
      'settle',
      'receipt',
      'qr',
    ],
    deva: ['उधार', 'पेमेंट', 'भुगतान', 'बाकी', 'थकबाकी'],
  },
  tax: {
    words: [
      'gst',
      'tax',
      'cgst',
      'sgst',
      'igst',
      'gstr',
      'invoice',
      'e-invoice',
      'einvoice',
      'liability',
      'itc',
      'hsn',
      'tally',
      'accounting',
      'export',
    ],
    deva: ['जीएसटी', 'कर', 'टैक्स', 'चालान'],
  },
  expenses: {
    words: [
      'expense',
      'spend',
      'spent',
      'cost',
      'bill paid',
      'rent',
      'salary',
      'kharcha',
    ],
    deva: ['खर्च', 'खर्चा'],
  },
  cash: {
    words: [
      'drawer',
      'cash in hand',
      'shift close',
      'closing',
      'float',
      'counter',
    ],
    deva: ['गल्ला', 'कॅश'],
  },
  customers: {
    words: [
      'customer',
      'client',
      'guest',
      'loyalty',
      'points',
      'review',
      'rating',
      'coupon',
      'campaign',
      'repeat',
      'regular',
      'visit',
      'came back',
      'buyer',
    ],
    deva: ['ग्राहक', 'कस्टमर'],
  },
  staff: {
    words: [
      'staff',
      'team',
      'employee',
      'shift',
      'roster',
      'schedule',
      'attendance',
      'who works',
      'cashier',
      'waiter',
      'role',
      'member',
    ],
    deva: ['कर्मचारी', 'स्टाफ'],
  },
  account: {
    words: [
      'plan',
      'subscription',
      'limit',
      'notification',
      'announcement',
      'setup',
      'onboarding',
    ],
  },
};

function matchesGroup(text: string, group: ToolGroup): boolean {
  const { words, deva } = INTENT[group];
  for (const w of words) {
    const re = new RegExp(
      `(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      'i',
    );
    if (re.test(text)) return true;
  }
  return (deva ?? []).some((d) => text.includes(d));
}

/** Groups a piece of operator text is about, in `TOOL_GROUPS` order. */
export function intentGroups(text: string): ToolGroup[] {
  const lower = text.toLowerCase();
  return TOOL_GROUPS.filter((g) => matchesGroup(lower, g));
}

export interface RoutedTools {
  /** Tool names to send, in order; the router tools are not included. */
  names: string[];
  groups: ToolGroup[];
  /** Where the groups came from, for the log line. */
  source: 'latest' | 'earlier' | 'default';
}

/**
 * Pick the tools for a turn.
 *
 * Groups come from the latest question; a follow-up with no domain words
 * ("and last month?") inherits the groups of the questions before it; with
 * nothing at all, sales and orders (what most questions are about).
 * `sales` matches broad words ("today", "week"), so it is dropped when a
 * more specific group also matched and there is not room for both.
 */
export function routeTools(
  available: readonly string[],
  userTexts: readonly string[],
  limit: number = MAX_ROUTED_TOOLS - 2,
): RoutedTools {
  const latest = userTexts[userTexts.length - 1] ?? '';
  let groups = intentGroups(latest);
  let source: RoutedTools['source'] = 'latest';
  if (!groups.length) {
    for (let i = userTexts.length - 2; i >= 0 && !groups.length; i--) {
      groups = intentGroups(userTexts[i]);
    }
    source = 'earlier';
  }
  if (!groups.length) {
    groups = [...DEFAULT_GROUPS];
    source = 'default';
  }

  const byGroup = new Map<ToolGroup, string[]>();
  for (const name of available) {
    const g = groupOf(name);
    if (!g) continue;
    byGroup.set(g, [...(byGroup.get(g) ?? []), name]);
  }

  const picked: string[] = ALWAYS.filter((n) => available.includes(n));
  const room = () => limit - picked.length;

  // Specific groups first; the broad `sales` group fills what is left; the
  // default groups top up a selection the role has few tools for (a STAFF
  // member asking about sales still gets their order tools).
  const specific = groups.filter((g) => g !== 'sales');
  const chosen = groups.includes('sales')
    ? [...specific, 'sales' as const]
    : specific;
  const ordered = [
    ...chosen,
    ...DEFAULT_GROUPS.filter((g) => !chosen.includes(g)),
  ].filter((g, i) => i < chosen.length || countIn(byGroup, chosen) < MIN_TOOLS);

  // Reads before writes inside a group, so a cap never drops the read that
  // answers the question in favour of a rarely used write.
  const sorted = (names: string[]) => [
    ...names.filter((n) =>
      /^(get|list|find|check|preview|search|validate)-/.test(n),
    ),
    ...names.filter(
      (n) => !/^(get|list|find|check|preview|search|validate)-/.test(n),
    ),
  ];

  // Round-robin across groups so two groups share the cap fairly.
  const queues = ordered.map((g) =>
    sorted(byGroup.get(g) ?? []).filter((n) => !picked.includes(n)),
  );
  while (room() > 0 && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (room() <= 0) break;
      const next = q.shift();
      if (next && !picked.includes(next)) picked.push(next);
    }
  }

  // Send in a stable order: registration order of the surface.
  const keep = new Set(picked);
  return {
    names: available.filter((n) => keep.has(n)),
    groups: chosen,
    source,
  };
}

/** What a question with no domain words is most likely about. */
const DEFAULT_GROUPS: readonly ToolGroup[] = ['orders', 'sales'];

/** Fewer tools than this from the chosen groups: top up from the defaults. */
const MIN_TOOLS = 6;

function countIn(
  byGroup: ReadonlyMap<ToolGroup, string[]>,
  groups: readonly ToolGroup[],
): number {
  return groups.reduce((n, g) => n + (byGroup.get(g)?.length ?? 0), 0);
}
