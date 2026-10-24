// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { EinvoiceDeadlines, PolicyClient } from '@ocopus/client-core';
import EinvoiceDeadlinesView from './EinvoiceDeadlines.svelte';

/**
 * TAX-3, Finance › GST: the badge counts invoices in the warning window
 * plus missed ones, each row says when to report by (or that it was
 * missed) and offers Record IRN; nothing shows a buyer or an amount.
 */

const deadlines: EinvoiceDeadlines = {
  applies: true,
  aatoBand: '10cr_plus',
  reportingDeadlineDays: 30,
  warnAfterDays: 20,
  today: '2026-10-24',
  warn: 2,
  expired: 1,
  pending: 5,
  invoices: [
    {
      orderId: 'o1',
      invoiceNumber: 'INV2627/000101',
      orderNumber: 'A-1',
      status: 'pending',
      taxDate: '2026-09-30',
      lastDay: '2026-10-29',
      daysLeft: 5,
      stage: 'warn',
    },
    {
      orderId: 'o2',
      invoiceNumber: 'INV2627/000102',
      orderNumber: 'A-2',
      status: 'failed',
      taxDate: '2026-09-25',
      lastDay: '2026-10-24',
      daysLeft: 0,
      stage: 'warn',
    },
    {
      orderId: 'o3',
      invoiceNumber: null,
      orderNumber: 'A-3',
      status: 'pending',
      taxDate: '2026-09-10',
      lastDay: '2026-10-09',
      daysLeft: -15,
      stage: 'expired',
    },
    {
      orderId: 'o4',
      invoiceNumber: 'INV2627/000104',
      orderNumber: 'A-4',
      status: 'pending',
      taxDate: '2026-10-20',
      lastDay: '2026-11-18',
      daysLeft: 25,
      stage: 'ok',
    },
  ],
};

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(d: EinvoiceDeadlines = deadlines) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(EinvoiceDeadlinesView, {
    target,
    props: {
      deadlines: d,
      businessId: 'b1',
      tenant: '/retail/kapda',
      client: {} as PolicyClient,
      onRecorded: () => undefined,
    },
  });
  flushSync();
  return target;
}

describe('EinvoiceDeadlines (Finance › GST)', () => {
  it('shows the badge count, the urgent rows only and a not-yet-due note', () => {
    const node = render();
    expect(node.textContent).toContain('3 need an IRN');
    const rows = node.querySelectorAll('li');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('INV2627/000101');
    expect(rows[0].textContent).toMatch(/Report by 29 Oct 2026/);
    expect(rows[1].textContent).toContain('Last day to report');
    expect(rows[2].textContent).toContain('A-3');
    expect(rows[2].textContent).toMatch(/Missed/);
    expect(node.textContent).toContain('2 more are not due yet');
    expect(node.querySelector('a')?.getAttribute('href')).toBe('/retail/kapda/orders/o1');
    expect(node.querySelectorAll('button')).toHaveLength(3);
    expect(node.textContent).not.toMatch(/₹|GSTIN/);
  });

  it('has no serious accessibility violation', async () => {
    const node = render();
    const result = await axe.run(node, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
