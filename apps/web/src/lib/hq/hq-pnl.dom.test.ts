// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const h = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return {
    url: new URL('https://app.test/franchise/trendz/pnl'),
    client: null as unknown,
  };
});
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return h.url;
    },
    params: { slug: 'trendz' },
    state: {},
  },
}));
vi.mock('$app/navigation', () => ({ goto: () => Promise.resolve() }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna' }) }));
vi.mock('$lib/files/save', () => ({ saveFile: vi.fn(async () => {}) }));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import HqPnlPage from '../../routes/(protected)/franchise/[slug]/pnl/+page.svelte';

/**
 * RX-44 HQ › Profit and loss: an outlet column per outlet (linked to its
 * own Books P&L where the caller may open it), the brand total per currency
 * with the inter-branch eliminations, shortened and closed outlets noted,
 * console-only and uncovered outlets named, money hidden for a role without
 * it; no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  h.url = new URL('https://app.test/franchise/trendz/pnl');
});

const T = (revenue: string, cos: string, exp: string, margin: number | null) => {
  const r = Number(revenue);
  const c = Number(cos);
  const e = Number(exp);
  return {
    revenue,
    costOfSales: cos,
    grossProfit: (r - c).toFixed(2),
    grossMarginPct: margin,
    otherIncome: '0.00',
    expenses: exp,
    totalIncome: revenue,
    totalExpenses: (c + e).toFixed(2),
    netProfit: (r - c - e).toFixed(2),
  };
};

const outlet = (id: string, name: string, o: Record<string, unknown> = {}) => ({
  businessId: id,
  name,
  kind: 'store',
  currency: 'INR',
  coverage: 'covered',
  graceUntil: null,
  link: null,
  from: '2026-10-01',
  comparisonFrom: null,
  lockedThrough: null,
  locked: false,
  totals: null,
  comparison: null,
  ...o,
});

const row = (
  key: string,
  name: string,
  type: string,
  group: string,
  section: string,
  amounts: string[],
  eliminated = '0.00',
) => {
  const total = amounts.reduce((s, a) => s + Number(a), 0);
  return {
    key,
    code: key,
    name,
    type,
    group,
    section,
    amounts,
    outletTotal: total.toFixed(2),
    eliminated,
    consolidated: (total - Number(eliminated)).toFixed(2),
    comparison: null,
  };
};

const REPORT = {
  from: '2026-10-01',
  to: '2026-10-27',
  today: '2026-10-27',
  compare: null,
  comparisonFrom: null,
  comparisonTo: null,
  money: true,
  outlets: [
    outlet('wh', 'DC Bhiwandi', {
      kind: 'warehouse',
      link: { type: 'retail', slug: 'dc' },
      totals: T('11100.00', '7000.00', '500.00', 36.9),
    }),
    outlet('gj', 'Surat', {
      from: '2026-10-06',
      lockedThrough: '2026-09-30',
      totals: T('3000.00', '2140.00', '300.00', 28.7),
    }),
  ],
  currencies: [
    {
      currency: 'INR',
      outletIds: ['wh', 'gj'],
      rows: [
        row('sales.gst.5', 'Sales @ 5%', 'income', 'sales', 'revenue', ['10000.00', '3000.00']),
        row(
          'sales.branch_transfer',
          'Branch transfer sales',
          'income',
          'sales',
          'revenue',
          ['1100.00', '0.00'],
          '1100.00',
        ),
        row(
          'cogs',
          'Cost of goods sold',
          'expense',
          'direct_expenses',
          'cost_of_sales',
          ['7000.00', '2000.00'],
          '1000.00',
        ),
        row(
          'branch_transfer_margin',
          'Branch transfer price difference',
          'expense',
          'direct_expenses',
          'cost_of_sales',
          ['0.00', '140.00'],
          '100.00',
        ),
        row('expense.cat:rent', 'Rent', 'expense', 'indirect_expenses', 'expenses', [
          '500.00',
          '300.00',
        ]),
      ],
      outletTotal: T('14100.00', '9140.00', '800.00', 35.2),
      eliminations: T('1100.00', '1100.00', '0.00', 0),
      consolidated: T('13000.00', '8040.00', '800.00', 38.2),
      comparison: null,
    },
  ],
  consoleOnly: [{ businessId: 'fz', name: 'Pune franchise' }],
  coverage: { covered: 3, grace: 0, uncovered: 1, writable: true },
  notCovered: [{ businessId: 'nc', name: 'Thane' }],
};

const data = {
  outcome: 'ok',
  brand: { id: 'f1', slug: 'trendz', name: 'Trendz', role: 'franchise_owner', logo: null },
  coverage: { covered: 3, grace: 0, uncovered: 1, writable: true },
  brands: null,
};

function harness(body: unknown) {
  const sent: URL[] = [];
  const fetch = vi.fn(async (req: Request) => {
    const url = new URL(req.url);
    sent.push(url);
    return new Response(JSON.stringify({ profitAndLoss: body }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  return sent;
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

function mountPage(): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: { client: createQueryClient(), component: HqPnlPage as never, props: { data } },
  });
  flushSync();
  return target;
}

const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe('HQ › Profit and loss (RX-44)', () => {
  it('outlet columns, eliminations and the brand total; notes and named outlets', async () => {
    const sent = harness(REPORT);
    const root = mountPage();
    await settle();
    expect(sent[0]?.pathname).toBe('/api/v1/franchise/f1/hq/profit-and-loss');
    expect(sent[0]?.search).toBe('');
    const page = root.querySelector('[data-testid="hq-pnl"]')!;
    // The warehouse links to its own Books P&L for the same days; Surat (no access) doesn't.
    const link = page.querySelector<HTMLAnchorElement>('[data-outlet-col="wh"] a')!;
    expect(link.getAttribute('href')).toBe(
      '/retail/dc/books/profit-and-loss?from=2026-10-01&to=2026-10-27',
    );
    expect(page.querySelector('[data-outlet-col="gj"] a')).toBeNull();
    const sale = text(page.querySelector('[data-row="sales.branch_transfer"]'));
    expect(sale).toContain('₹1,100.00');
    expect(text(page.querySelector('[data-row="sales.branch_transfer"] [data-consolidated]'))).toBe(
      '₹0.00',
    );
    expect(text(page.querySelector('[data-brand-gross]'))).toContain('₹4,960.00');
    expect(text(page.querySelector('[data-brand-gross]'))).toContain('38.2%');
    expect(text(page.querySelector('[data-brand-net]'))).toBe('₹4,160.00');
    const notes = text(root.querySelector('[data-testid="hq-pl-notes"]'));
    expect(notes).toContain('Surat');
    expect(notes).toContain('Closed through');
    expect(text(root.querySelector('[data-testid="hq-console-only"]'))).toContain('Pune franchise');
    expect(text(root)).toContain('Thane');
    await noAxeViolations(root);
  });

  it('asks for the range and comparison in the URL', async () => {
    h.url = new URL(
      'https://app.test/franchise/trendz/pnl?from=2026-09-01&to=2026-09-30&compare=last_year',
    );
    const sent = harness({ ...REPORT, from: '2026-09-01', to: '2026-09-30' });
    mountPage();
    await settle();
    expect(Object.fromEntries(sent[0]?.searchParams ?? [])).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
      compare: 'last_year',
    });
  });

  it('without revenue visibility: outlet names only, no figures', async () => {
    harness({
      ...REPORT,
      money: false,
      currencies: [],
      outlets: REPORT.outlets.map((o) => ({ ...o, totals: null })),
    });
    const root = mountPage();
    await settle();
    expect(text(root)).toContain('doesn’t show money');
    expect(text(root)).toContain('DC Bhiwandi');
    expect(text(root)).not.toContain('₹');
    await noAxeViolations(root);
  });
});
