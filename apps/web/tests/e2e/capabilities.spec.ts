import { expect, test } from '@playwright/test';
import { parseBusinessContext, type BusinessContext } from '@ocopus/client-core';
// The e2e suite is not a client bundle: it uses the server-side evaluation
// to state what each persona saw before TAURI-01 moved it behind the API.
import { NAV_ITEMS, resolveNav, type CapabilityContext } from '@ocopus/domain';
import { API_URL, BASE_URL, PASSWORD, grantFeatures, passConsent, signIn } from './support';
import { apiSession, member, owner, type Call, type Owner } from './catalog-fixtures';

/**
 * TAURI-01 persona parity against the live API and web build: each role's
 * sidebar is exactly the nav the old server-side `can()` produced for its
 * business context, every entry opens without an error, and the capability
 * endpoint keeps STAFF off every money surface.
 */

type Persona = { role: string; email: string };

// Everything a cafe can have that pos_test's Free plan may refuse is granted
// directly, so plan, feature and role gates all show up in one business.
const EXTRAS = [
  'menu',
  'tables',
  'kds',
  'reservations',
  'inventory',
  'expenses',
  'loyalty',
  'coupons',
  'campaigns',
  'team',
  'qr-ordering',
];

const UNBUILT = ['/reviews', '/delivery'];

let host: Owner;
const personas: Persona[] = [];

function oldNavHrefs(context: BusinessContext): string[] {
  // `capabilityContext` + `buildShellNav` as they were before TAURI-01.
  const ctx: CapabilityContext = {
    role: context.role,
    businessType: context.business.type,
    businessStatus: context.business.status,
    enabledFeatures: context.business.enabledFeatures,
    planFeatures: context.subscription?.planFeatures ?? null,
    graceActive: context.graceActive,
  };
  const items = NAV_ITEMS.filter((item) => item.id !== 'gst' || context.business.gst);
  const base = `/${context.business.type}/${context.business.slug}`;
  return resolveNav(ctx, items).flatMap((g) =>
    g.items.map((i) => (i.visibility === 'locked' ? 'locked:' : '') + `${base}${i.path}`),
  );
}

async function contextFor(call: Call): Promise<BusinessContext> {
  return parseBusinessContext(
    await call('GET', `/api/v1/business/slug/${host.business.slug}/context`),
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await owner('caps-owner', 'QA Capabilities Cafe');
  // Straight to the DB, so before any business-scoped request caches the
  // business's feature state (`biz-features`).
  await grantFeatures(host.business.id, EXTRAS);
  personas.push({ role: 'restaurant_owner', email: host.email });
  for (const role of ['manager', 'staff', 'accountant'] as const) {
    const user = await member(host, `caps-${role}`, role);
    personas.push({ role, email: user.email });
  }
});

test('the capability endpoint: ids only, per user, revalidated by ETag', async () => {
  const staff = personas.find((p) => p.role === 'staff')!;
  const call = await apiSession(staff.email);
  const set = await call<{ allowed: string[]; denied: Record<string, string>; version: string }>(
    'GET',
    `/api/v1/business/${host.business.id}/capabilities`,
  );
  expect(JSON.stringify(set)).not.toContain('/api/');
  expect(set.allowed).toContain('pos.sell');
  for (const money of [
    'home.money',
    'payments.summary',
    'expenses.summary',
    'customers.money',
    'drawer.history',
    'analytics.sales',
    'nav.payments',
  ]) {
    expect(set.allowed, money).not.toContain(money);
  }
  expect(Object.values(set.denied)).not.toContain('role');

  // Raw fetch for the headers.
  const signedIn = await fetch(`${API_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ email: staff.email, password: PASSWORD }),
  });
  const cookie = signedIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const url = `${API_URL}/api/v1/business/${host.business.id}/capabilities`;
  const first = await fetch(url, { headers: { cookie } });
  expect(first.headers.get('cache-control')).toContain('no-store');
  expect(first.headers.get('cache-control')).toContain('private');
  const etag = first.headers.get('etag');
  expect(etag).toBe(`"${set.version}"`);
  const again = await fetch(url, { headers: { cookie, 'if-none-match': etag! } });
  expect(again.status).toBe(304);
});

test('another tenant’s id is refused', async () => {
  const other = await owner('caps-other', 'QA Other Cafe');
  const staff = personas.find((p) => p.role === 'staff')!;
  const call = await apiSession(staff.email);
  await expect(call('GET', `/api/v1/business/${other.business.id}/capabilities`)).rejects.toThrow(
    /403/,
  );
});

for (const role of ['restaurant_owner', 'manager', 'staff', 'accountant']) {
  test(`${role}: the sidebar is the pre-TAURI-01 nav, and every entry opens`, async ({ page }) => {
    test.setTimeout(180_000);
    const persona = personas.find((p) => p.role === role)!;
    const expected = oldNavHrefs(await contextFor(await apiSession(persona.email)));

    await signIn(page, persona.email);
    await passConsent(page);
    await page.goto(`${host.business.base}/dashboard`);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toBeVisible();
    const links = nav.getByRole('link');
    const seen = await links.evaluateAll((as) =>
      as.map((a) => {
        const href = (a as HTMLAnchorElement).getAttribute('href') ?? '';
        return { href, locked: href.endsWith('/dashboard/billing') };
      }),
    );
    const shown = seen.filter((s) => !s.locked).map((s) => s.href);
    expect(shown).toEqual(expected.filter((h) => !h.startsWith('locked:')));
    expect(seen.filter((s) => s.locked).length).toBe(
      expected.filter((h) => h.startsWith('locked:')).length,
    );

    for (const href of shown) {
      // Nav entries whose page isn't built yet (pre-existing, unchanged by
      // TAURI-01): they fall through to the catch-all not-found page.
      if (UNBUILT.some((path) => href.endsWith(path))) continue;
      const response = await page.goto(href);
      expect(response?.status(), href).toBeLessThan(400);
      await expect(page.getByText("This page doesn't exist."), href).toHaveCount(0);
      await expect(page.getByText("Can't reach the server."), href).toHaveCount(0);
    }
  });
}
