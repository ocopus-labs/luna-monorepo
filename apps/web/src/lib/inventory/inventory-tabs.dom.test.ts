// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const vertical = vi.hoisted(() => ({ value: 'retail' as string }));
vi.mock('$lib/i18n/vertical', () => ({ businessVertical: () => vertical.value }));

import InventoryTabs from './InventoryTabs.svelte';
import InventoryGate from './InventoryGate.svelte';
import type { InventoryAccess, InventoryPage } from './access';

/**
 * UI-4b: the Stock area's two tab groups (never 13 tabs in one strip), the
 * access flags still decide which tabs show, prep only for a kitchen, and
 * the gate's three states on the shared `PageEmpty`.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  vertical.value = 'retail';
});

const PAGE: InventoryPage = {
  businessId: 'b1',
  businessName: 'Trendz Andheri',
  tenant: '/retail/trendz-andheri',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  role: 'manager',
  businessType: 'retail',
};
const all = new Proxy({} as InventoryAccess, { get: () => true });
const only = (flags: Partial<Record<keyof InventoryAccess, boolean>>) =>
  new Proxy({} as InventoryAccess, {
    get: (_t, k: string) => (flags as Record<string, boolean>)[k] ?? false,
  });

function tabs(): string[] {
  return [...document.querySelectorAll('nav a')].map((a) => a.textContent!.trim());
}

describe('InventoryTabs', () => {
  it('shows the stock group with a Purchasing tab, prep hidden in a shop', () => {
    app = mount(InventoryTabs, {
      target: document.body,
      props: { page: PAGE, access: all, current: 'stock' },
    });
    flushSync();
    expect(tabs()).toEqual([
      'Stock',
      'Counts',
      'Transfers',
      'Write-offs',
      'Variance',
      'Reorder',
      'Purchasing',
    ]);
    const current = document.querySelector('[aria-current="page"]');
    expect(current?.textContent?.trim()).toBe('Stock');
    expect(document.querySelector('a[href$="/inventory/purchase-orders"]')).not.toBeNull();
  });

  it('a kitchen gets Prep and its own word for write-offs', () => {
    vertical.value = 'restaurant';
    app = mount(InventoryTabs, {
      target: document.body,
      props: { page: { ...PAGE, businessType: 'restaurant' }, access: all, current: 'wastage' },
    });
    flushSync();
    expect(tabs()).toContain('Prep');
    expect(tabs()).toContain('Wastage');
  });

  it('a purchasing page shows the purchasing group, Stock leading back', async () => {
    app = mount(InventoryTabs, {
      target: document.body,
      props: { page: PAGE, access: all, current: 'bills' },
    });
    flushSync();
    expect(tabs()).toEqual([
      'Stock',
      'Purchase orders',
      'Goods received',
      'Bills',
      'Returns',
      'Payables',
      'Suppliers',
    ]);
    expect(document.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('Bills');
    const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('follows the role: no purchasing tab without any purchasing access', () => {
    app = mount(InventoryTabs, {
      target: document.body,
      props: { page: PAGE, access: only({ counts: true, wastage: true }), current: 'stock' },
    });
    flushSync();
    expect(tabs()).toEqual(['Stock', 'Counts', 'Write-offs']);
  });
});

describe('InventoryGate', () => {
  it('plan: names the plan and offers plans to an owner', () => {
    app = mount(InventoryGate, {
      target: document.body,
      props: { page: PAGE, reason: 'plan', owner: true },
    });
    flushSync();
    expect(document.body.textContent).toMatch(/size and colour/);
    expect(document.querySelector('a[href="/retail/trendz-andheri/settings/billing"]')).not.toBeNull();
  });

  it('feature off: an owner opens Features, others are told who can', () => {
    app = mount(InventoryGate, {
      target: document.body,
      props: { page: PAGE, reason: 'feature_disabled', owner: false },
    });
    flushSync();
    expect(document.body.textContent).toMatch(/An owner can turn on/);
    expect(document.querySelector('a[href$="/settings/features"]')).toBeNull();
  });

  it('forbidden: restricted, no action', () => {
    app = mount(InventoryGate, {
      target: document.body,
      props: { page: PAGE, reason: 'role', owner: false, forbiddenTitle: 'Variance is for managers' },
    });
    flushSync();
    expect(document.body.textContent).toContain('Variance is for managers');
    expect(document.querySelector('a')).toBeNull();
  });
});
