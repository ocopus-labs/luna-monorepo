/**
 * Tool-set narrowing for providers that cap how many tools a request may carry.
 *
 * An operator key can expose ~135 tools, but Groq rejects anything over 128 and
 * other providers have their own limits. Beyond the hard cap there is a softer
 * problem: model tool-selection accuracy degrades well before the limit, so
 * sending everything is not desirable even where it is allowed.
 *
 * Selection is deterministic and priority-ordered rather than arbitrary, and
 * the caller is expected to log what was dropped — a silently truncated tool
 * set looks identical to a model that simply chose not to act.
 */

/**
 * Domains in rough order of how often a POS operator asks about them.
 *
 * Matched against the *head noun* of the tool name — see `domainRank`. These
 * used to be matched as substrings, which ranked `list-purchase-orders` as a
 * core order tool because "purchase-orders" contains "order".
 */
const DOMAIN_PRIORITY = [
  'order',
  'menu',
  'item',
  'inventory',
  'stock',
  'sale',
  'analytic',
  'report',
  'payment',
  'invoice',
  'bill',
  'customer',
  'table',
  'reservation',
  'waitlist',
  'staff',
  'team',
  'shift',
  'schedule',
  'expense',
  'purchase',
  'supplier',
  'delivery',
  'kitchen',
  'loyalty',
  'coupon',
  'discount',
  'cash',
  'drawer',
  'tax',
  'receipt',
  'review',
  'search',
  'business',
  'accounting',
  'notification',
  'qr',
  'announcement',
  'subscription',
  'franchise',
  'onboarding',
];

/**
 * Verb classes. Reads come first: they are the bulk of what an assistant is
 * asked to do, they are safe, and dropping one is more damaging than dropping
 * a rarely-used mutation.
 */
const READ_VERBS = [
  'list',
  'get',
  'search',
  'find',
  'summary',
  'view',
  'check',
];
const WRITE_VERBS = ['create', 'add', 'update', 'set', 'assign', 'record'];

/**
 * Leading tokens that name an action rather than a subject.
 *
 * Only ever stripped from the front, and only when something follows — the
 * point is to expose the noun phrase, not to rewrite the name.
 */
const LEADING_VERBS: ReadonlySet<string> = new Set([
  ...READ_VERBS,
  ...WRITE_VERBS,
  'delete',
  'remove',
  'cancel',
  'close',
  'send',
  'adjust',
  'approve',
  'reject',
  'redeem',
  'process',
  'mark',
  'complete',
  'generate',
  'toggle',
  'refresh',
  'dismiss',
  'seat',
  'confirm',
  'calculate',
  'estimate',
  'preview',
  'validate',
  'detect',
  'download',
  'export',
  'import',
  'apply',
  'void',
  'split',
  'merge',
  'move',
  'invoke',
]);

/** Domain name → its priority index, for exact token lookups. */
const DOMAIN_INDEX: ReadonlyMap<string, number> = new Map(
  DOMAIN_PRIORITY.map((d, i) => [d, i]),
);

/**
 * Tool names are `verb-noun-phrase`, in either hyphen or underscore style.
 */
function tokenize(name: string): string[] {
  return name.toLowerCase().split(/[-_]+/).filter(Boolean);
}

/**
 * Crude singularisation — enough for tool names, which are plain English
 * plurals (`orders`, `categories`, `taxes`) and never irregular.
 */
function singular(token: string): string {
  if (token.endsWith('ies') && token.length > 4)
    return `${token.slice(0, -3)}y`;
  if (token.endsWith('ses') || token.endsWith('xes') || token.endsWith('ches'))
    return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

/**
 * Rank a tool by the domain it belongs to.
 *
 * The domain is the **first** noun in the name that names one, not any noun
 * anywhere in it. That distinction is the whole fix: `list-purchase-orders` is
 * a purchasing tool that happens to end in "orders", and substring matching
 * ranked it alongside `list-orders` at the very top — so under a tight cap it
 * displaced a genuine order tool the operator was far more likely to need.
 *
 * Falls back to the old substring scan only when no token names a domain, so
 * names that don't fit the `verb-noun` scheme still land somewhere sensible
 * rather than all piling up in the unknown bucket.
 */
function domainRank(name: string): number {
  const tokens = tokenize(name);
  // Strip the leading verb so `get-order` and `order-summary` rank alike.
  const nouns =
    tokens.length > 1 && LEADING_VERBS.has(tokens[0])
      ? tokens.slice(1)
      : tokens;

  for (const token of nouns) {
    const idx = DOMAIN_INDEX.get(token) ?? DOMAIN_INDEX.get(singular(token));
    if (idx !== undefined) return idx;
  }

  const lower = name.toLowerCase();
  const loose = DOMAIN_PRIORITY.findIndex((d) => lower.includes(d));
  // Unknown domains sort after every known one, but keep a stable position.
  return loose === -1 ? DOMAIN_PRIORITY.length : loose;
}

function verbRank(name: string): number {
  const lower = name.toLowerCase();
  if (READ_VERBS.some((v) => lower.startsWith(v))) return 0;
  if (WRITE_VERBS.some((v) => lower.startsWith(v))) return 1;
  return 2;
}

export interface ToolSelection<T> {
  tools: Record<string, T>;
  /** Names omitted because of the cap, highest-priority first. */
  dropped: string[];
  total: number;
}

/**
 * Keep at most `limit` tools, preferring core domains and read operations.
 *
 * Ties break on the tool name so the selection is stable across requests —
 * a tool set that changes between turns confuses both the model and anyone
 * reading the logs.
 */
export function selectTools<T>(
  tools: Record<string, T>,
  limit: number,
): ToolSelection<T> {
  const names = Object.keys(tools);
  if (names.length <= limit) {
    return { tools, dropped: [], total: names.length };
  }

  const ranked = [...names].sort((a, b) => {
    const dr = domainRank(a) - domainRank(b);
    if (dr !== 0) return dr;
    const vr = verbRank(a) - verbRank(b);
    if (vr !== 0) return vr;
    return a.localeCompare(b);
  });

  const kept = ranked.slice(0, limit);
  const dropped = ranked.slice(limit);

  const selected: Record<string, T> = {};
  for (const name of kept) selected[name] = tools[name];

  return { tools: selected, dropped, total: names.length };
}
