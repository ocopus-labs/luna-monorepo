// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const h = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return {
    url: new URL('https://app.test/retail/rx/books'),
    params: {} as Record<string, string>,
    client: null as unknown,
    goto: (() => Promise.resolve()) as (href: string) => Promise<void>,
  };
});
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return h.url;
    },
    get params() {
      return h.params;
    },
  },
}));
vi.mock('$app/navigation', () => ({ goto: (href: string) => h.goto(href) }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$lib/files/save', () => ({ saveFile: vi.fn(async () => {}) }));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { BooksAccess } from '../access';
import DayBook from '../../../routes/(protected)/[business]/[slug]/books/+page.svelte';
import TrialBalance from '../../../routes/(protected)/[business]/[slug]/books/trial-balance/+page.svelte';
import ProfitAndLoss from '../../../routes/(protected)/[business]/[slug]/books/profit-and-loss/+page.svelte';
import PeriodLock from '../../../routes/(protected)/[business]/[slug]/books/period-lock/+page.svelte';
import Accounts from '../../../routes/(protected)/[business]/[slug]/books/accounts/+page.svelte';
import Tally from '../../../routes/(protected)/[business]/[slug]/books/tally/+page.svelte';
import { saveFile } from '$lib/files/save';
import { accountLabel } from './labels';

/**
 * RX-30 Finance › Books: the day book shows each entry with its lines and
 * a link to its document, pages on the server's cursor and filters by
 * document type; the trial balance says "Balanced" with the server's
 * totals; P&L shows income, expenses and the net; the period lock is set
 * only by whoever may and lists its history; Pro, feature-off and STAFF
 * gates; empty books; per-currency switch; no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  h.url = new URL('https://app.test/retail/rx/books');
  h.params = {};
});

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const FULL: BooksAccess = {
  read: true,
  reason: null,
  exportCsv: true,
  lockHistory: true,
  setLock: true,
  tallyHistory: true,
  tallyExport: true,
  canEnableFeature: true,
  customers: true,
};

const data = (books: BooksAccess | null) => ({
  outcome: 'ok',
  context: {
    role: 'restaurant_owner',
    business: {
      id: 'b1',
      name: 'Rang Retail',
      type: 'retail',
      slug: 'rx',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      fyStartMonth: 4,
    },
  },
  user: { id: 'u1' },
  books,
});

const TODAY = '2026-10-26';
const overview = (
  currencies = [{ currency: 'INR', entries: 3, firstEntryDate: TODAY, lastEntryDate: TODAY }],
) => ({
  currency: 'INR',
  today: TODAY,
  currencies,
  lockedThrough: null,
});
const acct = (id: string, code: string, name: string, type = 'asset', group = 'cash') => ({
  id,
  code,
  name,
  type,
  group,
});
const ENTRY = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  entryDate: TODAY,
  documentDate: TODAY,
  kind: 'posting',
  sourceType: 'sales_invoice',
  sourceId: 'o1',
  currency: 'INR',
  narration: 'Sales invoice INV2627/000001',
  reversesEntryId: null,
  document: { kind: 'order', id: 'o1' },
  lines: [
    {
      accountId: 'a-d',
      accountCode: 'debtors',
      accountName: 'Sundry debtors',
      debit: 1050,
      credit: 0,
      partyType: 'customer',
      partyId: null,
    },
    {
      accountId: 'a-s',
      accountCode: 'sales.gst.5',
      accountName: 'Sales @ 5%',
      debit: 0,
      credit: 1000,
      partyType: null,
      partyId: null,
    },
    {
      accountId: 'a-c',
      accountCode: 'tax.output.cgst.2.5',
      accountName: 'Output CGST @ 2.5%',
      debit: 0,
      credit: 25,
      partyType: null,
      partyId: null,
    },
    {
      accountId: 'a-g',
      accountCode: 'tax.output.sgst.2.5',
      accountName: 'Output SGST @ 2.5%',
      debit: 0,
      credit: 25,
      partyType: null,
      partyId: null,
    },
  ],
  ...extra,
});

function harness(reply: (path: string, url: URL, req: Request) => Response | Promise<Response>) {
  const sent: URL[] = [];
  const fetch = vi.fn(async (req: Request) => {
    const url = new URL(req.url);
    sent.push(url);
    return reply(url.pathname, url, req);
  }) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  return sent;
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

function mountPage(component: unknown, books: BooksAccess | null = FULL): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: component as never,
      props: { data: data(books) },
    },
  });
  flushSync();
  return target;
}

const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('Books day book (RX-30)', () => {
  it('shows each entry with its lines and document link, pages on the cursor, no axe violations', async () => {
    const sent = harness((path, url) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/day-book'))
        return url.searchParams.get('cursor')
          ? json({
              currency: 'INR',
              entries: [
                ENTRY('e2', {
                  kind: 'reversal',
                  narration: 'Receipt RCP-2 for INV2627/000001',
                  sourceType: 'sales_payment',
                }),
              ],
              nextCursor: null,
            })
          : json({ currency: 'INR', entries: [ENTRY('e1')], nextCursor: 'c-1' });
      return json({});
    });
    const root = mountPage(DayBook);
    await settle();
    const table = root.querySelector('[data-day-book]')!;
    expect(text(table)).toContain('Sales invoice INV2627/000001');
    expect(text(table)).toContain('Sales @ 5%');
    expect(text(table)).toContain('Output CGST @ 2.5%');
    expect(text(table)).toContain('Walk-in');
    expect(text(table)).toContain('₹1,050.00');
    const link = [...root.querySelectorAll('a')].find(
      (a) => text(a) === 'Sales invoice INV2627/000001',
    )!;
    expect(link.getAttribute('href')).toBe('/retail/rx/orders/o1');
    const first = sent.find((u) => u.pathname.endsWith('/ledger/day-book'))!;
    expect(first.searchParams.get('from')).toBe('2026-10-01');
    expect(first.searchParams.get('to')).toBe(TODAY);
    expect(first.searchParams.get('currency')).toBe('INR');
    await noAxeViolations(root);

    const more = [...root.querySelectorAll('button')].find((b) => text(b) === 'Show more')!;
    more.click();
    await settle();
    expect(
      sent
        .filter((u) => u.pathname.endsWith('/ledger/day-book'))
        .at(-1)!
        .searchParams.get('cursor'),
    ).toBe('c-1');
    expect(root.querySelectorAll('[data-entry]')).toHaveLength(2);
    expect(text(root)).toContain('Reversal');
    expect([...root.querySelectorAll('button')].some((b) => text(b) === 'Show more')).toBe(false);
  });

  it('filters by document type from the URL and says when nothing matches', async () => {
    h.url = new URL('https://app.test/retail/rx/books?type=expense&from=2026-09-01&to=2026-09-30');
    const sent = harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/day-book'))
        return json({ currency: 'INR', entries: [], nextCursor: null });
      return json({});
    });
    const root = mountPage(DayBook);
    await settle();
    const q = sent.find((u) => u.pathname.endsWith('/ledger/day-book'))!.searchParams;
    expect([q.get('sourceType'), q.get('from'), q.get('to')]).toEqual([
      'expense',
      '2026-09-01',
      '2026-09-30',
    ]);
    expect(text(root.querySelector('[data-books-empty]'))).toBe(
      'No entries of this type in this period.',
    );
  });

  it('empty books: one teaching state, no report request', async () => {
    const sent = harness((path) =>
      path.endsWith('/ledger/overview') ? json(overview([])) : json({}),
    );
    const root = mountPage(DayBook);
    await settle();
    expect(text(root)).toContain('Nothing in the books yet');
    expect(sent.some((u) => u.pathname.endsWith('/ledger/day-book'))).toBe(false);
    await noAxeViolations(root);
  });

  it('two currencies: a switch, and the report asks for the chosen one only', async () => {
    h.url = new URL('https://app.test/retail/rx/books?currency=USD');
    const sent = harness((path) => {
      if (path.endsWith('/ledger/overview'))
        return json(
          overview([
            { currency: 'INR', entries: 3, firstEntryDate: TODAY, lastEntryDate: TODAY },
            { currency: 'USD', entries: 1, firstEntryDate: TODAY, lastEntryDate: TODAY },
          ]),
        );
      if (path.endsWith('/ledger/day-book'))
        return json({ currency: 'USD', entries: [], nextCursor: null });
      return json({});
    });
    const root = mountPage(DayBook);
    await settle();
    expect(root.querySelector('[aria-label="Currency: USD"]')).not.toBeNull();
    const q = sent.filter((u) => u.pathname.endsWith('/ledger/day-book'));
    expect(q.map((u) => u.searchParams.get('currency'))).toEqual(['USD']);
  });
});

describe('Books gates (RX-30)', () => {
  it('a lower plan: the plan notice, nothing fetched', async () => {
    const sent = harness(() => json({}));
    const root = mountPage(DayBook, {
      ...FULL,
      read: false,
      reason: 'plan',
      exportCsv: false,
      setLock: false,
      lockHistory: false,
    });
    await settle();
    expect(text(root)).toMatch(/Pro/);
    expect(sent).toHaveLength(0);
    await noAxeViolations(root);
  });

  it('feature off: the owner is sent to Features', async () => {
    harness(() => json({}));
    const root = mountPage(DayBook, { ...FULL, read: false, reason: 'feature_disabled' });
    await settle();
    expect(text(root)).toContain('Books are turned off');
    expect(root.querySelector('a[href="/retail/rx/settings/features"]')).not.toBeNull();
  });

  it('STAFF: no access, no figures, nothing fetched', async () => {
    const sent = harness(() => json({}));
    const root = mountPage(TrialBalance, {
      ...FULL,
      read: false,
      reason: 'role',
      canEnableFeature: false,
      exportCsv: false,
      setLock: false,
      lockHistory: false,
    });
    await settle();
    expect(text(root)).toContain('You can’t see the books');
    expect(text(root)).not.toMatch(/₹/);
    expect(sent).toHaveLength(0);
  });
});

describe('Trial balance, P&L, accounts (RX-30)', () => {
  it('trial balance: Balanced with the server totals, ordered by type, no axe violations', async () => {
    h.url = new URL('https://app.test/retail/rx/books/trial-balance?asOf=2026-10-20');
    const sent = harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/trial-balance'))
        return json({
          currency: 'INR',
          asOf: '2026-10-20',
          rows: [
            {
              account: acct('a-s', 'sales.gst.5', 'Sales @ 5%', 'income', 'sales'),
              debit: 0,
              credit: 1000,
              closingDebit: 0,
              closingCredit: 1000,
            },
            {
              account: acct('a-c', 'cash', 'Cash in hand'),
              debit: 1000,
              credit: 0,
              closingDebit: 1000,
              closingCredit: 0,
            },
          ],
          totalDebit: 1000,
          totalCredit: 1000,
          balanced: true,
        });
      return json({});
    });
    const root = mountPage(TrialBalance);
    await settle();
    expect(sent.find((u) => u.pathname.endsWith('/trial-balance'))!.searchParams.get('asOf')).toBe(
      '2026-10-20',
    );
    expect(root.querySelector('[data-balanced="yes"]')).not.toBeNull();
    expect(text(root.querySelector('[data-balanced]'))).toContain('Balanced');
    expect(text(root.querySelector('[data-total-debit]'))).toBe('₹1,000.00');
    expect(text(root.querySelector('[data-total-credit]'))).toBe('₹1,000.00');
    const rows = [...root.querySelectorAll('[data-trial-balance] tbody tr')].map((r) => text(r));
    expect(rows[0]).toContain('Cash in hand'); // assets before income
    expect(rows[1]).toContain('Sales @ 5%');
    await noAxeViolations(root);
  });

  const plTotals = (from: string, to: string, revenue: number, cos: number, exp: number) => ({
    from,
    to,
    revenue,
    costOfSales: cos,
    grossProfit: revenue - cos,
    grossMarginPct: revenue > 0 ? Math.round(((revenue - cos) * 1000) / revenue) / 10 : null,
    otherIncome: 0,
    expenses: exp,
    totalIncome: revenue,
    totalExpenses: cos + exp,
    netProfit: revenue - cos - exp,
  });
  const plBody = (compare: boolean, lockedThrough: string | null = null) => ({
    currency: 'INR',
    from: '2026-10-01',
    to: TODAY,
    income: [
      {
        account: acct('a-s', 'sales.gst.5', 'Sales @ 5%', 'income', 'sales'),
        section: 'revenue',
        amount: 1000,
        comparison: compare ? 800 : null,
      },
    ],
    expenses: [
      {
        account: acct('a-c', 'cogs', 'Cost of goods sold', 'expense', 'direct_expenses'),
        section: 'cost_of_sales',
        amount: 300,
        comparison: compare ? 300 : null,
      },
      {
        account: acct('a-r', 'expense.cat.rent', 'Rent', 'expense', 'indirect_expenses'),
        section: 'expenses',
        amount: 100,
        comparison: compare ? 100 : null,
      },
    ],
    totalIncome: 1000,
    totalExpenses: 400,
    netProfit: 600,
    totals: plTotals('2026-10-01', TODAY, 1000, 300, 100),
    compare: compare ? 'previous' : null,
    comparison: compare ? plTotals('2026-09-01', '2026-09-26', 800, 300, 100) : null,
    lockedThrough,
  });

  it('P&L: revenue, cost of sales, gross profit and margin, expenses and the net (RX-44)', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/profit-and-loss')) return json(plBody(false));
      return json({});
    });
    const root = mountPage(ProfitAndLoss);
    await settle();
    const pl = root.querySelector('[data-pl]')!;
    expect(text(pl)).toContain('Sales @ 5%');
    expect(text(pl)).toContain('Rent');
    expect(text(root.querySelector('[data-gross-profit]'))).toContain('₹700.00');
    expect(text(root.querySelector('[data-gross-profit]'))).toContain('70%');
    const net = text(root.querySelector('[data-net-profit]'));
    expect(net).toContain('Net profit');
    expect(net).toContain('₹600.00');
    // Each head opens its ledger for the same period.
    const link = root.querySelector<HTMLAnchorElement>('[data-account="cogs"] a')!;
    expect(link.getAttribute('href')).toContain('/books/accounts/a-c?');
    expect(link.getAttribute('href')).toContain('from=2026-10-01');
    expect(root.querySelector('[data-comparison-head]')).toBeNull();
    await noAxeViolations(root);
  });

  it('P&L against the previous period, with the period lock marked', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/profit-and-loss')) return json(plBody(true, '2026-10-05'));
      return json({});
    });
    const root = mountPage(ProfitAndLoss);
    await settle();
    expect(root.querySelector('[data-comparison-head]')).not.toBeNull();
    expect(text(root.querySelector('[data-account="sales.gst.5"]'))).toContain('+25%');
    expect(text(root.querySelector('[data-locked]'))).toContain('Part of this period is closed');
    await noAxeViolations(root);
  });

  it('accounts: grouped by type with today’s balance (Dr/Cr) and a statement link', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/accounts'))
        return json({
          accounts: [
            acct('a-c', 'cash', 'Cash in hand'),
            acct('a-s', 'sales.gst.5', 'Sales @ 5%', 'income', 'sales'),
            acct('a-b', 'bank', 'Bank account', 'asset', 'bank'),
          ],
        });
      if (path.endsWith('/ledger/trial-balance'))
        return json({
          currency: 'INR',
          asOf: TODAY,
          rows: [
            {
              account: acct('a-c', 'cash', 'Cash in hand'),
              debit: 1000,
              credit: 0,
              closingDebit: 1000,
              closingCredit: 0,
            },
            {
              account: acct('a-s', 'sales.gst.5', 'Sales @ 5%', 'income', 'sales'),
              debit: 0,
              credit: 1000,
              closingDebit: 0,
              closingCredit: 1000,
            },
          ],
          totalDebit: 1000,
          totalCredit: 1000,
          balanced: true,
        });
      return json({});
    });
    const root = mountPage(Accounts);
    await settle();
    expect(text(root.querySelector('[data-accounts="asset"]'))).toContain('₹1,000.00 Dr');
    expect(text(root.querySelector('[data-accounts="asset"]'))).toContain('—'); // bank: no entries
    expect(text(root.querySelector('[data-accounts="income"]'))).toContain('₹1,000.00 Cr');
    expect(root.querySelector('a[href="/retail/rx/books/accounts/a-c"]')).not.toBeNull();
    await noAxeViolations(root);
  });
});

describe('Period lock (RX-30)', () => {
  it('owner/accountant: sets it after a confirm, history from the audit, no axe violations', async () => {
    const puts: unknown[] = [];
    harness(async (path, _url, req) => {
      if (path.endsWith('/ledger/overview'))
        return json({ ...overview(), lockedThrough: '2026-08-31' });
      if (path.endsWith('/period-lock/history'))
        return json({
          changes: [
            {
              id: 'h2',
              at: '2026-10-02T06:00:00Z',
              lockedThrough: '2026-07-31',
              previous: '2026-08-31',
              byName: 'Asha',
            },
            {
              id: 'h1',
              at: '2026-09-02T06:00:00Z',
              lockedThrough: '2026-08-31',
              previous: null,
              byName: null,
            },
          ],
        });
      if (path.endsWith('/period-lock') && req.method === 'PUT') {
        puts.push(await req.clone().json());
        return json({ lockedThrough: '2026-09-30', updatedAt: 'x' });
      }
      return json({});
    });
    const root = mountPage(PeriodLock);
    await settle();
    expect(text(root.querySelector('[data-locked-through]'))).toContain('31 Aug 2026');
    const history = root.querySelector('[data-lock-history]')!;
    expect(text(history)).toContain('Reopened days');
    expect(text(history)).toContain('Former team member');
    await noAxeViolations(root);
    const date = root.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(date.value).toBe('2026-09-30'); // last month end
    root.querySelector<HTMLFormElement>('form')!.requestSubmit();
    await settle();
    const confirm = [...document.querySelectorAll('button')]
      .filter((b) => text(b) === 'Close the books')
      .at(-1)!;
    confirm.click();
    await settle();
    expect(puts).toEqual([{ lockedThrough: '2026-09-30' }]);
  });

  it('a manager reads the lock and its history but cannot set it', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/period-lock/history')) return json({ changes: [] });
      return json({});
    });
    const root = mountPage(PeriodLock, { ...FULL, setLock: false, canEnableFeature: false });
    await settle();
    expect(root.querySelector('input[type="date"]')).toBeNull();
    expect(text(root)).toContain('The owner or the accountant closes the books.');
    expect(text(root)).toContain('The period lock hasn’t been set yet.');
  });
});

describe('Export to Tally (RX-32)', () => {
  const FILE = {
    id: 'x1',
    provider: 'tally',
    format: 'xml',
    from: '2026-09-01',
    to: '2026-09-30',
    startDate: '2026-09-01T00:00:00.000Z',
    endDate: '2026-09-30T00:00:00.000Z',
    status: 'ready',
    recordCount: 42,
    error: null,
    createdBy: 'u1',
    createdByName: 'Neha',
    createdAt: '2026-10-02T06:30:00.000Z',
    downloadedAt: null,
    downloadCount: 0,
  };

  it('creates the file for the URL period, downloads it, lists the history; no axe violations', async () => {
    h.url = new URL('https://app.test/retail/rx/books/tally?from=2026-09-01&to=2026-09-30');
    const posted: unknown[] = [];
    const sent = harness(async (path, _url, req) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/tally/exports') && req.method === 'POST') {
        posted.push(await req.json());
        return json({ message: 'ok', export: FILE }, 201);
      }
      if (path.endsWith('/ledger/tally/exports')) return json({ exports: [FILE], total: 1 });
      if (path.endsWith('/ledger/tally/exports/x1/download'))
        return new Response('<ENVELOPE/>', { headers: { 'content-type': 'application/xml' } });
      return json({});
    });
    const root = mountPage(Tally);
    await settle();
    expect(text(root.querySelector('h1'))).toBe('Export to Tally');
    expect(text(root.querySelector('[data-tally-history]'))).toContain('42 vouchers');
    expect(text(root.querySelector('[data-tally-history]'))).toContain('Neha');
    await noAxeViolations(root);
    root.querySelector<HTMLButtonElement>('[data-tally-create]')!.click();
    await settle();
    expect(posted).toEqual([{ from: '2026-09-01', to: '2026-09-30' }]);
    expect(sent.some((u) => u.pathname.endsWith('/ledger/tally/exports/x1/download'))).toBe(true);
    expect(vi.mocked(saveFile)).toHaveBeenCalledWith(expect.anything(), 'tally-2026-09-01_to_2026-09-30.xml');
  });

  it('books in another currency: told Tally is rupees only, the button is off', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview'))
        return json({
          ...overview([{ currency: 'AED', entries: 2, firstEntryDate: TODAY, lastEntryDate: TODAY }]),
          currency: 'AED',
        });
      if (path.endsWith('/ledger/tally/exports')) return json({ exports: [], total: 0 });
      return json({});
    });
    const root = mountPage(Tally);
    await settle();
    expect(text(root)).toContain('Tally files are in rupees only');
    expect(root.querySelector<HTMLButtonElement>('[data-tally-create]')!.disabled).toBe(true);
    expect(text(root)).toContain('No Tally files yet');
  });

  it('a reader without export sees the history but no create button; the tab only with access', async () => {
    harness((path) => {
      if (path.endsWith('/ledger/overview')) return json(overview());
      if (path.endsWith('/ledger/tally/exports')) return json({ exports: [FILE], total: 1 });
      return json({});
    });
    const root = mountPage(Tally, { ...FULL, tallyExport: false });
    await settle();
    expect(root.querySelector('[data-tally-create]')).toBeNull();
    expect(root.querySelector('[data-tally-history]')).not.toBeNull();
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    const none = mountPage(DayBook, { ...FULL, tallyHistory: false, tallyExport: false });
    await settle();
    expect([...none.querySelectorAll('a')].some((a) => text(a) === 'Export to Tally')).toBe(false);
  });
});

describe('account labels', () => {
  it('names template and rate heads; expense heads keep their category name', () => {
    expect(accountLabel({ code: 'debtors', name: 'x' })).toBe('Sundry debtors');
    expect(accountLabel({ code: 'sales.gst.12', name: 'x' })).toBe('Sales @ 12%');
    expect(accountLabel({ code: 'sales_returns.gst.5', name: 'x' })).toBe('Sales returns @ 5%');
    expect(accountLabel({ code: 'tax.output.igst.18', name: 'x' })).toBe('Output IGST @ 18%');
    expect(accountLabel({ code: 'tax.input.cgst.9', name: 'x' })).toBe('Input CGST @ 9%');
    expect(accountLabel({ code: 'expense.cat.abc', name: 'Rent' })).toBe('Rent');
    expect(accountLabel({ code: 'something.new', name: 'Server name' })).toBe('Server name');
  });
});
