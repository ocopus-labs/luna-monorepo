// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const h = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return { client: null as unknown, goto: null as unknown as (href: string) => Promise<void> };
});
vi.mock('$app/state', () => ({
  page: {
    url: new URL('https://app.test/franchise/trendz/outlets'),
    params: { slug: 'trendz' },
    state: {},
  },
}));
vi.mock('$app/navigation', () => ({
  goto: (href: string) => h.goto(href),
  invalidate: () => Promise.resolve(),
}));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna' }) }));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import HqOutletsPage from '../../routes/(protected)/franchise/[slug]/outlets/+page.svelte';

/**
 * ML-3 HQ › Outlets: the owner adds a warehouse from here. The dialog says
 * what a warehouse is (no selling) and that it has its own plan before the
 * wizard opens in warehouse mode on the franchise create path; an existing
 * warehouse is marked on its row; no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const OUTLETS = [
  {
    id: 'b1',
    name: 'Trendz Andheri',
    slug: 'trendz-andheri',
    type: 'retail',
    businessKind: 'store',
    franchiseRelation: 'company',
    coverage: 'covered',
  },
  {
    id: 'b2',
    name: 'Trendz DC',
    slug: 'trendz-dc',
    type: 'retail',
    businessKind: 'warehouse',
    franchiseRelation: 'company',
    coverage: 'covered',
  },
];

function harness() {
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    const body = path.endsWith('/businesses')
      ? { businesses: OUTLETS }
      : { codes: [], joinCodes: [] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const went: string[] = [];
  h.goto = async (href: string) => void went.push(href);
  return went;
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

function mountPage(role = 'franchise_owner'): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  const data = {
    outcome: 'ok',
    brand: { id: 'f1', slug: 'trendz', name: 'Trendz', role, logo: null },
    coverage: { covered: 2, grace: 0, uncovered: 0, writable: true },
    brands: null,
    user: { id: 'u1' },
  };
  app = mount(QueryHarness, {
    target,
    props: { client: createQueryClient(), component: HqOutletsPage as never, props: { data } },
  });
  flushSync();
  return target;
}

const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe('HQ › Outlets: add a warehouse (ML-3)', () => {
  it('marks the warehouse row and opens the warehouse wizard after the plan note', async () => {
    const went = harness();
    const root = mountPage();
    await settle();
    const list = text(root.querySelector('[data-testid="hq-outlets"]'));
    expect(list).toMatch(/Trendz DC\s*Warehouse/);
    expect(list).not.toMatch(/Trendz Andheri\s*Warehouse/);
    await noAxeViolations(root);

    const add = root.querySelector<HTMLButtonElement>('[data-testid="hq-add-warehouse"]')!;
    expect(text(add)).toBe('Add a warehouse');
    add.click();
    await settle();
    const dialog = document.body.querySelector<HTMLElement>(
      '[role="alertdialog"], [role="dialog"]',
    )!;
    expect(text(dialog)).toContain('A warehouse has its own plan');
    expect(text(dialog)).toContain('no POS, menu, tables or guest pages');
    expect(text(dialog)).toContain('HQ counts its figures only once it is on Enterprise');
    await noAxeViolations(dialog);
    const go = [...dialog.querySelectorAll('button')].find(
      (b) => text(b) === 'Continue to set up',
    )!;
    go.click();
    await settle();
    expect(went).toEqual(['/business/setup?franchise=f1&kind=warehouse']);
  });

  it('only the brand owner can add one', async () => {
    harness();
    const root = mountPage('area_manager');
    await settle();
    expect(root.querySelector('[data-testid="hq-add-warehouse"]')).toBeNull();
  });
});
