import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { TableTile } from '@ocopus/ui';
import { waitingOrderBadge } from '$lib/tables/waiting-badge';
import { approvals } from './approvals.svelte';
import WaitingOrdersChip from './WaitingOrdersChip.svelte';

/**
 * CQ-12: the "N waiting" chip in the POS header and the Tables toolbar, and
 * a free table with a QR order waiting.
 */
let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (app) unmount(app);
  app = null;
  approvals.count = null;
  document.body.innerHTML = '';
});

const noViolations = async () => {
  const results = await axe.run(document.body, { rules: { region: { enabled: false } } });
  expect(results.violations.map((v) => v.id)).toEqual([]);
};

describe('WaitingOrdersChip', () => {
  it('links to the Approval list with the count while orders wait', async () => {
    approvals.count = 2;
    app = mount(WaitingOrdersChip, {
      target: document.body,
      props: { tenant: '/restaurant/apla', touch: true },
    });
    flushSync();
    const link = document.querySelector<HTMLAnchorElement>('a[data-waiting-orders]');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe('/restaurant/apla/orders/pending-approval');
    expect(link!.textContent).toContain('2 waiting');
    expect(link!.getAttribute('aria-label')).toBe('2 waiting for approval. Open the list');
    // A count only: never an amount.
    expect(link!.textContent).not.toMatch(/₹|\d+\.\d\d/);
    await noViolations();
  });

  it('follows the count, and renders nothing while none wait or the count is unknown', () => {
    app = mount(WaitingOrdersChip, {
      target: document.body,
      props: { tenant: '/restaurant/apla' },
    });
    flushSync();
    expect(document.querySelector('[data-waiting-orders]')).toBeNull();
    approvals.count = 1;
    flushSync();
    expect(document.querySelector('[data-waiting-orders]')?.textContent).toContain('1 waiting');
    approvals.count = 0;
    flushSync();
    expect(document.querySelector('[data-waiting-orders]')).toBeNull();
  });
});

describe('a free table with a QR order waiting', () => {
  it('shows the badge and reads it out with the table, not "Free / Start order" alone', async () => {
    app = mount(TableTile, {
      target: document.body,
      props: { name: 'T4', status: 'free', detail: '4 seats', call: waitingOrderBadge(1) },
    });
    flushSync();
    const tile = document.querySelector('button')!;
    expect(tile.querySelector('[data-call-badge]')?.textContent).toContain('Order');
    expect(tile.textContent).toContain('QR orders waiting for approval: 1');
    await noViolations();
  });

  it('has no badge when nothing waits', () => {
    app = mount(TableTile, {
      target: document.body,
      props: { name: 'T4', status: 'free', detail: '4 seats', call: waitingOrderBadge(0) },
    });
    flushSync();
    expect(document.querySelector('[data-call-badge]')).toBeNull();
  });
});
