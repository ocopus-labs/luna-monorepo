import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import pg from 'pg';
import { passConsent, signIn } from '../e2e/support';
import { expect } from './golden-fixtures';
import { probe, type ProbeResult } from './page-structure-probe';

// UI-3 page structure (ui-system plan §3, archetypes.md §10): the key staff
// and HQ pages, on the Trendz retail demo (its own copy, RETAIL_DEMO_NS=ps by
// default, seeded here when missing), at 1280 × 800 (the TB-X306X tablet) and
// 1440 × 900. On every page and both sizes it fails on
//   - numeric or currency text cut by an ellipsis, a clip or a line clamp;
//   - the page scrolling sideways, or any table's scroller scrolling sideways;
// and at 1280 × 800 on more targets under 40 px in the main area than the
// page's entry in page-structure.baseline.json (a shrink-only ratchet).
// A page in the baseline's `known` list may keep that many truncated
// figures / sideways tables until its UI-4 PR fixes it; that list only
// shrinks too.
//
// Update the ratchet after a fix: PAGE_STRUCTURE_UPDATE=1 (only lowers
// entries; a new page gets its first count). archetypes.md §10.

test.describe.configure({ mode: 'serial' });

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = join(HERE, 'page-structure.baseline.json');
const NS = process.env.PAGE_STRUCTURE_NS ?? 'ps';
const PREFIX = `trendz${NS}`;
const OWNER = `${PREFIX}.owner@example.test`;
const PASSWORD = process.env.RETAIL_DEMO_PASSWORD ?? 'Trendz@Demo2026';
const STORE = `/retail/${PREFIX}-andheri`;
const DC = `/retail/${PREFIX}-dc`;
const HQ = `/franchise/${PREFIX}-fashion`;
const UPDATE = process.env.PAGE_STRUCTURE_UPDATE === '1';

const VIEWPORTS = [
  { name: 'tablet', width: 1280, height: 800 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

/** The pages, by name: the five reference pages first, then high-traffic ones (UI-0 report). */
const PAGES: { name: string; path: () => string }[] = [
  { name: 'hq-purchasing', path: () => `${HQ}/purchasing` },
  { name: 'store-dashboard', path: () => `${STORE}/dashboard` },
  { name: 'products', path: () => `${STORE}/menu/items` },
  { name: 'product-detail', path: () => `${STORE}/menu/items/${oxfordId}` },
  { name: 'settings-inventory', path: () => `${STORE}/settings/inventory` },
  { name: 'hq-today', path: () => HQ },
  { name: 'hq-transfers', path: () => `${HQ}/transfers` },
  { name: 'orders-history', path: () => `${STORE}/orders/history` },
  { name: 'orders-returns', path: () => `${STORE}/orders/returns` },
  { name: 'stock', path: () => `${DC}/inventory` },
  { name: 'purchase-orders', path: () => `${DC}/inventory/purchase-orders` },
  { name: 'stock-transfers', path: () => `${DC}/inventory/transfers` },
  { name: 'payments', path: () => `${STORE}/payments` },
  { name: 'gst', path: () => `${STORE}/gst` },
  { name: 'books', path: () => `${STORE}/books` },
  { name: 'team', path: () => `${STORE}/team` },
  { name: 'reports', path: () => `${STORE}/dashboard/reports` },
  // UI-4c: the Retail/ERP report pages and their widest statements.
  { name: 'payables', path: () => `${DC}/inventory/payables` },
  { name: 'bills', path: () => `${DC}/inventory/bills` },
  { name: 'trial-balance', path: () => `${STORE}/books/trial-balance` },
  { name: 'gstr3b', path: () => `${STORE}/gst/gstr3b` },
  { name: 'receivables', path: () => `${STORE}/receivables` },
  // UI-4d: the Orders and Finance pages a shop opens all day.
  { name: 'orders-overview', path: () => `${STORE}/orders` },
  { name: 'orders-open', path: () => `${STORE}/orders/pending` },
  { name: 'cash-drawer', path: () => `${STORE}/cash-drawer` },
  { name: 'upi-to-verify', path: () => `${STORE}/payments/upi` },
  // UI-4e: the customer side and the assistant.
  { name: 'customers', path: () => `${STORE}/customers` },
  { name: 'loyalty', path: () => `${STORE}/loyalty` },
  { name: 'campaigns', path: () => `${STORE}/campaigns` },
  { name: 'coupons', path: () => `${STORE}/coupons` },
  { name: 'assistant', path: () => `${STORE}/assistant` },
  // UI-4f: Settings on the Settings-form archetype.
  { name: 'settings-general', path: () => `${STORE}/settings` },
  { name: 'settings-hours', path: () => `${STORE}/settings/hours` },
  { name: 'settings-payment-methods', path: () => `${STORE}/settings/payment-methods` },
  { name: 'settings-payment-gateways', path: () => `${STORE}/settings/payments/credentials` },
  { name: 'settings-tax', path: () => `${STORE}/settings/tax` },
  { name: 'settings-promotions', path: () => `${STORE}/settings/promotions` },
  { name: 'settings-online-store', path: () => `${STORE}/settings/online-ordering` },
  { name: 'settings-guest-pages', path: () => `${STORE}/settings/guest-pages` },
  { name: 'settings-devices', path: () => `${STORE}/settings/devices` },
  { name: 'settings-offline', path: () => `${STORE}/settings/offline` },
  { name: 'settings-notifications', path: () => `${STORE}/settings/notifications` },
  { name: 'settings-features', path: () => `${STORE}/settings/features` },
  { name: 'settings-billing', path: () => `${STORE}/settings/billing` },
  // UI-4h: analytics, team, account.
  { name: 'owner-home', path: () => `${STORE}/owner` },
  { name: 'analytics', path: () => `${STORE}/dashboard/analytics` },
  { name: 'reports-builder', path: () => `${STORE}/dashboard/reports/builder` },
  { name: 'retail-sell-through', path: () => `${STORE}/dashboard/reports/retail/sell-through` },
  { name: 'retail-ageing', path: () => `${STORE}/dashboard/reports/retail/ageing` },
  { name: 'salespeople', path: () => `${STORE}/dashboard/reports/salespeople` },
  { name: 'exports', path: () => `${STORE}/exports` },
  { name: 'team-attendance', path: () => `${STORE}/team/attendance` },
  { name: 'team-leave', path: () => `${STORE}/team/leave` },
  { name: 'team-schedule', path: () => `${STORE}/team/schedule` },
  { name: 'account-home', path: () => '/dashboard' },
  { name: 'account-profile', path: () => '/dashboard/settings' },
  { name: 'account-security', path: () => '/dashboard/security' },
  { name: 'account-notifications', path: () => '/dashboard/notifications' },
  { name: 'account-privacy', path: () => '/dashboard/privacy' },
  { name: 'account-billing', path: () => '/dashboard/billing' },
];

interface PageBaseline {
  /** Targets under 40 px in the main area at 1280 × 800. */
  smallTargets: number;
  /** Known defects a UI-4 PR still has to fix (each may only go down). */
  known?: { truncatedNumeric?: number; tableOverflow?: number };
}
interface Baseline {
  $comment?: string;
  pages: Record<string, PageBaseline>;
}

let oxfordId = '';
const measured: Record<string, { tablet?: ProbeResult; desktop?: ProbeResult }> = {};

function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('page-structure runs only on pos_test');
  return url;
}

async function query<T>(sql: string, params: unknown[]): Promise<T[]> {
  const c = new pg.Client({ connectionString: databaseUrl() });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}

/** Seed the demo copy when it isn't there (a no-op seed takes seconds). */
function ensureDemo() {
  const apiDir = join(HERE, '..', '..', '..', 'api');
  execFileSync('pnpm', ['seed:retail-demo'], {
    cwd: apiDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    timeout: 900_000,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl(),
      RETAIL_DEMO_NS: NS,
      // Customers the seed writes are never read here; any key will do.
      FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY ?? 'a'.repeat(64),
    },
  });
}

/** Wait for the main area to stop loading (no busy region, network quiet). */
async function settled(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page
    .waitForFunction(
      () => !document.querySelector('main [aria-busy="true"], #main [aria-busy="true"]'),
      null,
      {
        timeout: 20_000,
      },
    )
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
}

const KNOWN_KEYS = ['truncatedNumeric', 'tableOverflow'] as const;

/** A page's next entry: its current counts, never above its old entry (a new page takes them as is). */
function shrinkEntry(was: PageBaseline | undefined, now: ReturnType<typeof counts>): PageBaseline {
  if (!was) return shrinkEntry({ smallTargets: now.smallTargets, known: now }, now);
  const known: NonNullable<PageBaseline['known']> = {};
  for (const key of KNOWN_KEYS) {
    const n = Math.min(now[key], was.known?.[key] ?? 0);
    if (n) known[key] = n;
  }
  const smallTargets = Math.min(now.smallTargets, was.smallTargets);
  return Object.keys(known).length ? { smallTargets, known } : { smallTargets };
}

/** Lower every entry to what was measured; add pages that have none. Never raises. */
function shrinkBaseline(base: Baseline): Baseline {
  const pages: Record<string, PageBaseline> = {};
  for (const { name } of PAGES) {
    const m = measured[name];
    if (m?.tablet && m.desktop)
      pages[name] = shrinkEntry(base.pages[name], counts(m.tablet, m.desktop));
  }
  return { $comment: base.$comment, pages };
}

function counts(tablet: ProbeResult, desktop: ProbeResult) {
  return {
    smallTargets: tablet.smallTargets.length,
    truncatedNumeric: Math.max(tablet.truncatedNumeric.length, desktop.truncatedNumeric.length),
    tableOverflow: Math.max(tablet.tableOverflow.length, desktop.tableOverflow.length),
  };
}

test.beforeAll(async () => {
  test.setTimeout(960_000);
  ensureDemo();
  const rows = await query<{ id: string }>(
    `select i.id from catalog_items i
       join catalogs c on c.id = i.catalog_id
       join businesses b on b.id = c.business_id
      where b.slug = $1 and i.name = 'Slim Fit Oxford Shirt' limit 1`,
    [`${PREFIX}-andheri`],
  );
  oxfordId = rows[0]?.id ?? '';
  expect(oxfordId, 'the demo item (Slim Fit Oxford Shirt) at Andheri').not.toBe('');
});

/** Open one page at both sizes and probe it. */
async function measure(page: Page, entry: (typeof PAGES)[number], problems: string[]) {
  const result: { tablet?: ProbeResult; desktop?: ProbeResult } = {};
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(entry.path());
    await settled(page);
    expect(new URL(page.url()).pathname, `${entry.name} opened`).toBe(
      new URL(entry.path(), page.url()).pathname,
    );
    const r = await page.evaluate(probe);
    result[vp.name] = r;
    if (r.pageOverflow > 0) {
      problems.push(`${entry.name} @${vp.width}: the page scrolls sideways by ${r.pageOverflow}px`);
    }
  }
  return result as Required<typeof result>;
}

/** Compare one page's counts with its baseline entry. */
function judge(
  name: string,
  m: Required<(typeof measured)[string]>,
  allowed: PageBaseline,
  out: { problems: string[]; shrinkable: string[] },
) {
  const now = counts(m.tablet, m.desktop);
  const check = (what: string, current: number, limit: number, detail: unknown[]) => {
    if (current > limit) {
      out.problems.push(
        `${name}: ${current} ${what}, ${limit} allowed ${JSON.stringify(detail.slice(0, 5))}`,
      );
    } else if (current < limit) {
      out.shrinkable.push(`${name}: ${what} ${limit} → ${current}`);
    }
  };
  check('truncated figure(s)', now.truncatedNumeric, allowed.known?.truncatedNumeric ?? 0, [
    ...m.tablet.truncatedNumeric,
    ...m.desktop.truncatedNumeric,
  ]);
  check('table(s) scrolling sideways', now.tableOverflow, allowed.known?.tableOverflow ?? 0, [
    ...m.tablet.tableOverflow,
    ...m.desktop.tableOverflow,
  ]);
  check(
    'target(s) under 40 px at 1280 × 800',
    now.smallTargets,
    allowed.smallTargets,
    m.tablet.smallTargets,
  );
}

test('page structure: no cut figures, no sideways scroll, targets ratcheted', async ({ page }) => {
  test.setTimeout(900_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, OWNER, PASSWORD);
  await passConsent(page);
  const baseline = readBaseline();
  const out = { problems: [] as string[], shrinkable: [] as string[] };

  for (const entry of PAGES) {
    const m = await measure(page, entry, out.problems);
    measured[entry.name] = m;
    const allowed = baseline.pages[entry.name];
    if (allowed) judge(entry.name, m, allowed, out);
    else if (!UPDATE) out.problems.push(`${entry.name}: no entry in page-structure.baseline.json`);
  }

  if (UPDATE && out.problems.length === 0) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(shrinkBaseline(baseline), null, 2)}\n`);
    console.log('page-structure baseline written (entries only lowered; new pages added)');
  } else if (out.shrinkable.length) {
    const list = out.shrinkable.join('\n  ');
    console.log(`page-structure: baseline can shrink (PAGE_STRUCTURE_UPDATE=1):\n  ${list}`);
  }
  expect(
    out.problems,
    'archetypes.md §10: use DataTable / KpiGrid / PageHeader, 40 px targets',
  ).toEqual([]);
});
