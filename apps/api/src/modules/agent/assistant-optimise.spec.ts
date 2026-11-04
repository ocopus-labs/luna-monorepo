import {
  MAX_ROUTED_TOOLS,
  groupOf,
  intentGroups,
  routeTools,
} from './tool-groups';
import {
  KEEP_RESULTS_TURNS,
  MAX_REPLAYED_MESSAGES,
  compactHistory,
  userTexts,
} from './history-compaction';
import {
  MAX_ROWS,
  MAX_STRING,
  OMITTED_RESULT,
  compactToolOutput,
} from './tool-output-compact';
import { titleFrom, todayIn } from './assistant-text';
import { buildSystemPrompt } from './system-prompt';

/** A retail owner's surface, in registration order (from `--list-tools`). */
const RETAIL_OWNER =
  `list-orders get-order get-order-by-number get-active-orders get-order-stats update-order-status get-full-menu list-menu-items get-menu-item list-categories toggle-item-availability update-item-price update-menu-item create-menu-item list-inventory get-inventory-item get-low-stock-alerts get-inventory-stats list-stock-counts get-wastage get-variance-report list-payments get-payment get-payment-summary get-payments-by-order create-payment get-dashboard-stats get-sales-summary get-top-selling-items get-peak-hours get-revenue-trends get-payment-breakdown list-team-members get-team-member list-expenses get-expense-summary list-expense-categories create-expense global-search list-customers get-customer find-customer-by-phone get-customer-with-orders get-customer-insights get-customer-stats create-customer update-customer delete-customer get-loyalty-tiers list-active-loyalty-promotions get-current-cash-drawer-session get-cash-drawer-history open-cash-drawer close-cash-drawer get-tax-settings get-gst-summary export-tax-report list-purchase-orders get-purchase-order create-purchase-order receive-purchase-order-items get-business-subscription get-subscription-usage get-notification-history list-reviews get-review-aggregate get-onboarding-status`.split(
    ' ',
  );

describe('tool routing', () => {
  const route = (...texts: string[]) => routeTools(RETAIL_OWNER, texts);

  it.each([
    ["How are today's sales compared with last week?", 'get-dashboard-stats'],
    ['What were my top 5 selling items this month?', 'get-top-selling-items'],
    ['Which items are running low on stock?', 'get-low-stock-alerts'],
    ['How much GST have we collected this month?', 'get-gst-summary'],
    ['How did customers pay this week, cash vs UPI?', 'get-payment-breakdown'],
    ['What did we spend on expenses this month?', 'get-expense-summary'],
    ['Who is on my team?', 'list-team-members'],
    ['Any purchase orders waiting to be received?', 'list-purchase-orders'],
    ['Mark the paneer tikka as unavailable', 'toggle-item-availability'],
    ['आज की बिक्री कितनी है?', 'get-sales-summary'],
    ['उधार किसका बाकी है?', 'list-payments'],
  ])('%s → sends %s', (question, tool) => {
    expect(route(question).names).toContain(tool);
  });

  it(`never sends more than ${MAX_ROUTED_TOOLS - 2} tools (router tools make ${MAX_ROUTED_TOOLS})`, () => {
    const all = route(
      'sales stock orders payments gst expenses customers staff menu drawer',
    );
    expect(all.names.length).toBeLessThanOrEqual(MAX_ROUTED_TOOLS - 2);
  });

  it('a follow-up with no domain words keeps the earlier question’s tools', () => {
    const r = route('Which items are low on stock?', 'and the one before?');
    expect(r.source).toBe('earlier');
    expect(r.names).toContain('get-low-stock-alerts');
  });

  it('falls back to sales and orders when nothing matches', () => {
    const r = route('hmm');
    expect(r.source).toBe('default');
    expect(r.groups).toEqual(['orders', 'sales']);
  });

  it('is deterministic and keeps registration order', () => {
    const a = route('top items this month').names;
    const b = route('top items this month').names;
    expect(a).toEqual(b);
    const positions = a.map((n) => RETAIL_OWNER.indexOf(n));
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
  });

  it('only sends tools the role has, topped up when its groups are thin', () => {
    const staff = ['list-orders', 'get-order', 'list-inventory'];
    // STAFF has no sales tools: the order tools come along instead.
    expect(routeTools(staff, ['sales today']).names).toEqual([
      'list-orders',
      'get-order',
    ]);
  });

  it('classifies purchase orders as stock, not orders', () => {
    expect(groupOf('list-purchase-orders')).toBe('stock');
    expect(groupOf('get-gst-summary')).toBe('tax');
    expect(intentGroups('which ingredients are low')).toContain('stock');
  });
});

describe('history compaction', () => {
  const user = (id: string) => ({
    id,
    role: 'user',
    parts: [{ type: 'text', text: `q ${id}` }],
  });
  const answer = (id: string) => ({
    id,
    role: 'assistant',
    parts: [
      {
        type: 'tool-get-sales-summary',
        toolCallId: `c-${id}`,
        state: 'output-available',
        input: {},
        output: { kind: 'record', data: { netSales: 100 } },
      },
      { type: 'text', text: `₹100 ${id}` },
    ],
  });
  const thread = (pairs: number) =>
    Array.from({ length: pairs }, (_, i) => [
      user(`u${i}`),
      answer(`a${i}`),
    ]).flat();

  it('keeps recent results and stubs older ones, leaving the text', () => {
    const { messages, stubbed } = compactHistory(thread(4));
    expect(stubbed).toBe(4 - KEEP_RESULTS_TURNS);
    const first = messages[1].parts[0] as { output: unknown };
    const last = messages[messages.length - 1].parts[0] as { output: unknown };
    expect(first.output).toEqual(OMITTED_RESULT);
    expect(last.output).toEqual({ kind: 'record', data: { netSales: 100 } });
    expect((messages[1].parts[1] as { text: string }).text).toBe('₹100 a0');
  });

  it(`replays at most ${MAX_REPLAYED_MESSAGES} messages, starting at a question`, () => {
    const { messages, dropped } = compactHistory(thread(20));
    expect(messages.length).toBeLessThanOrEqual(MAX_REPLAYED_MESSAGES);
    expect(messages[0].role).toBe('user');
    expect(dropped).toBe(40 - messages.length);
  });

  it('never touches the trailing turn (an approval continuation resumes it)', () => {
    const msgs = [user('u0'), answer('a0')];
    expect(compactHistory(msgs).messages[1]).toBe(msgs[1]);
  });

  it('collects the operator’s recent words for the router', () => {
    expect(userTexts(thread(5), 2)).toEqual(['q u3', 'q u4']);
  });
});

describe('tool output compaction', () => {
  it('drops display hints, nulls and empty values', () => {
    const out = compactToolOutput({
      kind: 'table',
      title: 'Low stock',
      columns: [{ key: 'name', label: 'Item', format: 'text' }],
      rows: [{ name: 'Kurta', note: null, tags: [], sku: '' }],
    });
    expect(out).toEqual({ title: 'Low stock', rows: [{ name: 'Kurta' }] });
  });

  it('caps rows and says how many there were', () => {
    const rows = Array.from({ length: MAX_ROWS + 10 }, (_, i) => ({ i }));
    const out = compactToolOutput({ kind: 'table', columns: [], rows }) as {
      rows: unknown[];
      totalRows: number;
    };
    expect(out.rows).toHaveLength(MAX_ROWS + 1);
    expect(out.rows[MAX_ROWS]).toEqual({ truncated: 10 });
    expect(out.totalRows).toBe(MAX_ROWS + 10);
  });

  it('keeps a record’s data, not its repeated fields', () => {
    const out = compactToolOutput({
      kind: 'record',
      fields: [{ label: 'Net sales', value: 5, format: 'money' }],
      data: { netSales: 5, currency: 'INR' },
    });
    expect(out).toEqual({ data: { netSales: 5, currency: 'INR' } });
  });

  it('cuts very long strings and never changes a number', () => {
    const out = compactToolOutput({
      note: 'x'.repeat(1000),
      total: 12345.67,
    }) as {
      note: string;
      total: number;
    };
    expect(out.note.length).toBe(MAX_STRING + 1);
    expect(out.total).toBe(12345.67);
  });
});

describe('system prompt', () => {
  const base = {
    businessName: 'Neelvastra',
    businessType: 'retail',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    userName: 'Rohit',
    userRole: 'restaurant_owner',
    today: 'Wednesday 4 November 2026',
  };

  it('shares one static prefix across businesses and puts the date last', () => {
    const a = buildSystemPrompt(base);
    const b = buildSystemPrompt({
      ...base,
      businessName: 'Bench Kitchen',
      businessType: 'restaurant',
    });
    const prefix = a.slice(0, a.indexOf('## This conversation'));
    expect(b.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeGreaterThan(1500);
    expect(a.trimEnd().endsWith('Today is Wednesday 4 November 2026.')).toBe(
      true,
    );
  });

  it('tells the model a STAFF member sees no money totals', () => {
    expect(buildSystemPrompt({ ...base, userRole: 'staff' })).toContain(
      'does not see money totals',
    );
    expect(buildSystemPrompt(base)).not.toContain('does not see money totals');
  });

  it('asks for the period, ₹ grouping and an honest "I don’t know"', () => {
    const p = buildSystemPrompt(base);
    expect(p).toContain('Name the period');
    expect(p).toContain('₹1,24,500');
    expect(p).toContain('"I don\'t know"');
  });
});

describe('assistant text helpers', () => {
  it('dates in the business timezone', () => {
    // 20:00 UTC on 4 Nov is already 5 Nov in India.
    expect(todayIn('Asia/Kolkata', new Date('2026-11-04T20:00:00Z'))).toBe(
      'Thursday 5 November 2026',
    );
  });

  it('titles a thread from its question, on a word break', () => {
    expect(titleFrom('How are sales today?')).toBe('How are sales today');
    const long = titleFrom(
      'Compare this week with last week for every outlet and every category please',
    );
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(49);
  });
});
