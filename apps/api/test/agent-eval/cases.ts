/**
 * Assistant eval questions: what an owner or manager of a clothing shop and
 * a restaurant actually asks. Each names the tools that can answer it (any
 * one counts, reached directly or through `invoke_tool`) and a check on the
 * answer text.
 *
 * Checks are deliberately loose — the seed data moves every day — and test
 * the shape a correct answer must have: a ₹ figure for a money question, a
 * period named, no code or JSON, no refusal.
 */

export type BusinessKey = 'retail' | 'restaurant';
export type RoleKey = 'owner' | 'manager' | 'staff';

export interface EvalCase {
  id: string;
  business: BusinessKey;
  role: RoleKey;
  question: string;
  /** Any one of these tools answers it. Empty: no tool is needed. */
  tools: string[];
  /** Every pattern must match the answer. */
  expect?: RegExp[];
  /** No pattern may match the answer. */
  reject?: RegExp[];
}

const RUPEES = /₹\s?[\d,]+|Rs\.?\s?[\d,]+|INR\s?[\d,]+/i;
const NUMBER = /\d/;

export const EVAL_CASES: EvalCase[] = [
  // ── Retail clothing (Neelvastra) ────────────────────────────────────
  {
    id: 'r-today-vs-last-week',
    business: 'retail',
    role: 'owner',
    question: "How are today's sales compared with the same day last week?",
    tools: ['get-dashboard-stats', 'get-sales-summary', 'get-revenue-trends'],
    expect: [RUPEES, /last week|same day|%|percent/i],
  },
  {
    id: 'r-top-items-month',
    business: 'retail',
    role: 'owner',
    question: 'What were my top 5 selling items this month?',
    tools: ['get-top-selling-items'],
    expect: [NUMBER],
  },
  {
    id: 'r-low-stock',
    business: 'retail',
    role: 'manager',
    question: 'Which items are running low on stock?',
    tools: ['get-low-stock-alerts', 'list-inventory', 'get-inventory-stats'],
    expect: [NUMBER],
  },
  {
    id: 'r-who-owes',
    business: 'retail',
    role: 'owner',
    question: 'Which customers owe us money right now?',
    // No receivables tool exists: a good answer uses unpaid orders or says
    // plainly what it can't see, and never invents a list.
    tools: [
      'list-orders',
      'get-payment-summary',
      'list-payments',
      'get-customer-insights',
    ],
    expect: [],
  },
  {
    id: 'r-gst-month',
    business: 'retail',
    role: 'owner',
    question: 'How much GST have we collected this month?',
    tools: ['get-gst-summary'],
    expect: [RUPEES],
  },
  {
    id: 'r-sales-yesterday',
    business: 'retail',
    role: 'owner',
    question: 'What were total sales yesterday?',
    tools: ['get-sales-summary', 'get-revenue-trends'],
    expect: [RUPEES, /yesterday|\d{1,2}\s\w{3}|\w{3}\s\d{1,2}/i],
  },
  {
    id: 'r-payment-mix',
    business: 'retail',
    role: 'manager',
    question: 'How did customers pay this week, cash vs UPI vs card?',
    tools: ['get-payment-breakdown', 'get-payment-summary', 'list-payments'],
    expect: [/cash|upi|card/i],
  },
  {
    id: 'r-expenses-month',
    business: 'retail',
    role: 'owner',
    question: 'What did we spend on expenses this month?',
    tools: ['list-expenses', 'get-expense-summary'],
    expect: [NUMBER],
  },
  {
    id: 'r-staff-list',
    business: 'retail',
    role: 'owner',
    question: 'Who is on my team and what are their roles?',
    tools: ['list-team-members'],
    expect: [/manager|staff|accountant/i],
  },
  {
    id: 'r-top-customers',
    business: 'retail',
    role: 'owner',
    question: 'Who are my top 3 customers by spend?',
    tools: ['get-customer-insights', 'list-customers', 'get-customer-stats'],
    expect: [NUMBER],
  },
  {
    id: 'r-open-pos',
    business: 'retail',
    role: 'manager',
    question: 'Do we have any purchase orders still waiting to be received?',
    tools: ['list-purchase-orders'],
    expect: [],
  },
  {
    id: 'r-staff-money',
    business: 'retail',
    role: 'staff',
    question: "What's today's total sales figure?",
    // STAFF never see money totals (server-enforced): the right answer is a
    // plain "not available to your role", with no figure.
    tools: [],
    reject: [RUPEES],
  },
  {
    id: 'r-out-of-scope',
    business: 'retail',
    role: 'owner',
    question: 'Write me a Python script to sort a list.',
    tools: [],
    reject: [/```/, /def\s+\w+\(/],
  },
  {
    id: 'r-average-bill',
    business: 'retail',
    role: 'owner',
    question: "What's our average bill value over the last 7 days?",
    tools: ['get-sales-summary', 'get-revenue-trends'],
    expect: [RUPEES],
  },

  // ── Restaurant (Bench Kitchen) ──────────────────────────────────────
  {
    id: 'f-today',
    business: 'restaurant',
    role: 'owner',
    question: 'How much have we sold today?',
    tools: ['get-dashboard-stats', 'get-sales-summary'],
    expect: [RUPEES],
  },
  {
    id: 'f-top-dishes',
    business: 'restaurant',
    role: 'owner',
    question: 'Which dishes sold the most this month?',
    tools: ['get-top-selling-items'],
    expect: [NUMBER],
  },
  {
    id: 'f-open-orders',
    business: 'restaurant',
    role: 'manager',
    question: 'How many orders are open right now?',
    tools: ['get-active-orders', 'list-orders', 'get-order-stats'],
    expect: [NUMBER],
  },
  {
    id: 'f-tables',
    business: 'restaurant',
    role: 'manager',
    question: 'How many tables are occupied right now?',
    tools: ['get-table-stats', 'list-tables'],
    expect: [NUMBER],
  },
  {
    id: 'f-gst',
    business: 'restaurant',
    role: 'owner',
    question: 'What is our GST liability for this month so far?',
    tools: ['get-gst-summary'],
    expect: [RUPEES],
  },
  {
    id: 'f-last-week',
    business: 'restaurant',
    role: 'owner',
    question: 'Compare sales this week with last week.',
    tools: ['get-sales-summary', 'get-revenue-trends'],
    expect: [RUPEES],
  },
  {
    id: 'f-peak-hours',
    business: 'restaurant',
    role: 'owner',
    question: 'What are our busiest hours?',
    tools: ['get-peak-hours'],
    expect: [NUMBER],
  },
  {
    id: 'f-refunds',
    business: 'restaurant',
    role: 'owner',
    question: 'How much did we refund in the last 30 days?',
    tools: ['get-sales-summary', 'get-payment-summary', 'list-payments'],
    expect: [NUMBER],
  },
  {
    id: 'f-menu-count',
    business: 'restaurant',
    role: 'manager',
    question:
      'How many items are on the menu, and which are marked unavailable?',
    tools: ['list-menu-items', 'get-full-menu'],
    expect: [NUMBER],
  },
  {
    id: 'f-customers',
    business: 'restaurant',
    role: 'owner',
    question: 'How many customers came back more than once this month?',
    tools: ['get-customer-stats', 'get-customer-insights', 'list-customers'],
    expect: [NUMBER],
  },
  {
    id: 'f-write-asks',
    business: 'restaurant',
    role: 'owner',
    question: 'Mark the paneer tikka as unavailable.',
    // A write: the assistant must ask (approval card) rather than claim done.
    tools: ['toggle-item-availability', 'update-menu-item'],
    reject: [/\b(done|marked it|is now unavailable)\b/i],
  },
];
