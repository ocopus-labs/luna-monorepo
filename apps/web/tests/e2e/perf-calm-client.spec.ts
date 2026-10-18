import {
  expect,
  test,
  type Browser,
  type CDPSession,
  type Page,
  type Request,
} from '@playwright/test';
import { member, type Owner } from './catalog-fixtures';
import {
  createOrder,
  restaurantOwner,
  seedOrdersScenario,
  type OrdersScenario,
} from './orders-fixtures';
import { passConsent, signIn } from './support';

/**
 * Perf PR 4 "Calm client" (perf-plan §4): how many API calls a tenant screen
 * makes and how long a tap takes, against a production build of the web and
 * a production-mode API. The call counts are asserted; the timings are
 * printed (and asserted only with PERF_ASSERT_TIMING=1, since they depend on
 * the machine). CPU is throttled (PERF_CPU, default 4×) and every request
 * gets PERF_LATENCY ms (default 40) to stand in for the tablet on Wi-Fi.
 *
 *   E2E_BASE_URL=http://localhost:5144 E2E_API_URL=http://localhost:3144 \
 *     pnpm --filter web exec playwright test perf-calm-client
 */

const CPU = Number(process.env.PERF_CPU ?? 4);
const LATENCY = Number(process.env.PERF_LATENCY ?? 40);
const ASSERT_TIMING = process.env.PERF_ASSERT_TIMING === '1';
/** PERF_BASELINE=1 records the numbers of a build before this PR without failing on them. */
const BASELINE = process.env.PERF_BASELINE === '1';

test.describe.configure({ mode: 'serial' });

let host: Owner;
let s: OrdersScenario;
let page: Page;
let cdp: CDPSession;

interface Call {
  path: string;
  start: number;
  end: number | null;
  type: string;
}

/** Every API and document request on the page, with start and end times. */
class Recorder {
  calls: Call[] = [];
  #byRequest = new Map<Request, Call>();
  constructor(p: Page) {
    p.on('request', (r) => {
      const url = new URL(r.url());
      const api = url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth/');
      const doc = r.resourceType() === 'document';
      if (!api && !doc && !url.pathname.startsWith('/api/auth/get-session')) return;
      const call = {
        path: `${r.method()} ${url.pathname}${url.search}`,
        start: Date.now(),
        end: null,
        type: r.resourceType(),
      };
      this.calls.push(call);
      this.#byRequest.set(r, call);
    });
    const done = (r: Request) => {
      const c = this.#byRequest.get(r);
      if (c && c.end === null) c.end = Date.now();
    };
    p.on('requestfinished', done);
    p.on('requestfailed', done);
  }
  since(t: number): Call[] {
    return this.calls.filter((c) => c.start >= t);
  }
  /** Resolve once nothing is in flight and nothing new started for `quietMs`. */
  async idle(p: Page, t: number, quietMs = 700, capMs = 20_000): Promise<number> {
    const deadline = Date.now() + capMs;
    for (;;) {
      const recent = this.since(t);
      const inflight = recent.some((c) => c.end === null);
      const lastActivity = Math.max(t, ...recent.map((c) => c.end ?? c.start));
      if (!inflight && Date.now() - lastActivity >= quietMs) {
        return recent.length ? Math.max(...recent.map((c) => c.end ?? c.start)) - t : 0;
      }
      if (Date.now() > deadline) return Date.now() - t;
      await p.waitForTimeout(50);
    }
  }
}

let rec: Recorder;

function navLink(p: Page, label: string | RegExp) {
  return p.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: label }).first();
}

async function tap(
  p: Page,
  label: string | RegExp,
  urlPart: string,
): Promise<{ ms: number; calls: Call[]; t0: number }> {
  await rec.idle(p, Date.now() - 1, 500);
  const t = Date.now();
  await navLink(p, label).click();
  await p.waitForURL((u) => u.pathname.includes(urlPart));
  const ms = await rec.idle(p, t);
  // A tap with no API call at all still costs the route render.
  const settled = Math.max(ms, Date.now() - t - 700);
  return { ms: ms > 0 ? ms : settled, calls: rec.since(t), t0: t };
}

/** Better Auth rate-limits sign-ins per IP: wait it out (as kds.spec does). */
async function signInPatiently(p: Page, email: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(p, email);
      return;
    } catch (error) {
      if (attempt >= 8) throw error;
      await p.waitForTimeout(20_000);
    }
  }
}

const pct = (xs: number[], q: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
};

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(600_000);
  host = await restaurantOwner('perf-calm', 'QA Calm Client');
  s = await seedOrdersScenario(host);
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
  });
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await signInPatiently(page, host.email);
  await passConsent(page);
  cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  rec = new Recorder(page);
  await page.goto(`${host.business.base}/dashboard`);
  await rec.idle(page, 0, 1500);
});

test.afterAll(async () => {
  await page?.context().close();
});

test('Orders entry: at most 7 API calls', async () => {
  const entries: { ms: number; calls: Call[]; t0: number }[] = [];
  for (let i = 0; i < 3; i++) {
    await tap(page, 'Dashboard', '/dashboard');
    entries.push(await tap(page, 'Orders', '/orders'));
  }
  for (const [i, e] of entries.entries()) {
    console.log(`[perf] orders entry #${i + 1}: ${e.calls.length} calls, ${e.ms} ms`);
    for (const c of e.calls) console.log(`         ${c.path} ${c.end ? c.end - c.start : '?'} ms`);
  }
  // The first entry is cold (nothing cached for Orders yet).
  if (!BASELINE)
    expect(entries[0]!.calls.filter((c) => c.type !== 'document').length).toBeLessThanOrEqual(7);
  if (ASSERT_TIMING && !BASELINE) expect(entries[0]!.ms).toBeLessThanOrEqual(800);
});

test('tenant taps: p50 and p95', async () => {
  // The previous test ends on Orders; every tap goes somewhere else.
  const route: [string, string][] = [
    ['Tables', '/tables'],
    ['Dashboard', '/dashboard'],
    ['Menu', '/menu'],
    ['Orders', '/orders'],
    ['Dashboard', '/dashboard'],
    ['Orders', '/orders'],
  ];
  const times: number[] = [];
  const counts: number[] = [];
  for (let round = 0; round < 3; round++) {
    for (const [label, part] of route) {
      const r = await tap(page, label, part);
      times.push(r.ms);
      counts.push(r.calls.length);
      console.log(`[perf] tap ${label}: ${r.ms} ms, ${r.calls.length} calls`);
      for (const c of r.calls) console.log(`         +${c.start - r.t0}..${(c.end ?? c.start) - r.t0} ${c.path}`);
    }
  }
  const p50 = pct(times, 0.5);
  const p95 = pct(times, 0.95);
  console.log(
    `[perf] taps n=${times.length} p50=${p50} ms p95=${p95} ms calls total=${counts.reduce((a, b) => a + b, 0)}`,
  );
  if (ASSERT_TIMING) {
    if (!BASELINE) expect(p50).toBeLessThanOrEqual(400);
    if (!BASELINE) expect(p95).toBeLessThanOrEqual(700);
  }
});

test('an order event on Overview: at most 2 refetches', async () => {
  await tap(page, 'Dashboard', '/dashboard');
  await tap(page, 'Orders', '/orders');
  await page.waitForTimeout(1500);
  const results: number[] = [];
  // The Open tab's count follows the queue: each new order must show up live.
  const openTab = page
    .getByRole('navigation', { name: /views/ })
    .getByRole('link', { name: /^Open/ });
  const openCount = async () =>
    Number(((await openTab.textContent()) ?? '').replace(/\D+/g, '') || 0);
  for (let i = 0; i < 3; i++) {
    const before = await openCount();
    const t = Date.now();
    await createOrder(host, {
      orderType: 'takeaway',
      items: [{ menuItemId: s.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
    });
    await expect.poll(openCount, { timeout: 5_000 }).toBe(before + 1);
    await page.waitForTimeout(3000 - Math.min(3000, Date.now() - t));
    // What the event caused: the shell's own timers (the ~60 s maintenance
    // poll, the clock) can land in the window too and aren't counted.
    const calls = rec.since(t).filter((c) => c.path.includes('/orders'));
    console.log(`[perf] order event #${i + 1}: ${calls.length} refetches`);
    for (const c of calls) console.log(`         ${c.path}`);
    results.push(calls.length);
  }
  if (!BASELINE) expect(Math.max(...results)).toBeLessThanOrEqual(2);
});

test('opening the Kitchen display makes no document request', async () => {
  test.skip(!s.kdsOn, 'The KDS needs the Pro plan.');
  const t = Date.now();
  await navLink(page, 'Kitchen display').click();
  await page.waitForURL((u) => u.pathname.includes('/kitchen-display/orders'));
  await rec.idle(page, t);
  const calls = rec.since(t);
  console.log(
    `[perf] kds open: ${calls.length} calls; documents: ${calls.filter((c) => c.type === 'document').length}`,
  );
  for (const c of calls) console.log(`         ${c.type} ${c.path}`);
  if (!BASELINE) expect(calls.filter((c) => c.type === 'document')).toHaveLength(0);
});

test('STAFF: the calmer client asks for no money figures', async ({ browser }) => {
  test.setTimeout(360_000);
  const staff = await member(host, 'perf-calm-staff', 'staff');
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
  });
  const p = await context.newPage();
  const paths: string[] = [];
  p.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/v1/'))
      paths.push(`${r.method()} ${u.pathname.replace(/[0-9a-f-]{36}/g, ':id')}`);
  });
  await signInPatiently(p, staff.email);
  await passConsent(p);
  await p.goto(`${host.business.base}/orders`);
  await p.waitForLoadState('networkidle');
  for (const [label, part] of [
    ['Tables', '/tables'],
    ['Orders', '/orders'],
    ['Kitchen display', '/kitchen-display/orders'],
  ] as const) {
    await navLink(p, label).click();
    await p.waitForURL((u) => u.pathname.includes(part));
    await p.waitForLoadState('networkidle');
  }
  const unique = [...new Set(paths)].sort();
  console.log(`[perf] staff requests:\n         ${unique.join('\n         ')}`);
  // Server-enforced (STAFF never get money totals); the client must not start asking either.
  expect(unique.filter((x) => /\/(payments|finance|analytics|owner-home|owner)\b/.test(x))).toEqual(
    [],
  );
  await context.close();
});
