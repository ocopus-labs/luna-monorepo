import { businessRoute, can, getResourceLabel } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PageServerLoad } from './$types';

/**
 * What the business home may show (analytics-brief §4, §6.1), from the
 * capability map on the server so the manifest never reaches the browser.
 *
 *  - `home` (operational, every member) is always read;
 *  - `money` gates `analytics/overview`: STAFF never request it (ANL-FR-38),
 *    so no money value reaches their network log;
 *  - each "Now" link only when the caller can open the page behind it.
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { home: null };
  const ctx = capabilityContext(data.context);
  const allowed = (path: string, method: 'GET' | 'POST' = 'GET', features?: string[]) =>
    can(ctx, { route: businessRoute(path, method), ...(features ? { features } : {}) }).allowed;
  const type = data.context.business.type;
  return {
    home: {
      money: allowed('analytics/overview'),
      setup: allowed('onboarding'),
      newOrder: allowed('orders', 'POST', ['pos']),
      assistant: allowed('agent/sessions', 'GET', ['ai-assistant']),
      reports: {
        gst: allowed('tax/gst-summary'),
        exports: allowed('accounting/exports'),
      },
      links: {
        orders: allowed('orders'),
        kitchen: allowed('orders/active', 'GET', ['kds']),
        tables: allowed('tables', 'GET', ['tables']),
        drawer: allowed('cash-drawer/current'),
        openDrawer: allowed('cash-drawer/open', 'POST'),
        approvals: allowed('expenses/pending', 'GET', ['expenses']),
        inventory: allowed('inventory', 'GET', ['inventory']),
        reservations: allowed('reservations', 'GET', ['reservations']),
        team: allowed('team', 'GET', ['team']),
        payments: allowed('payments/summary'),
        qr: allowed('tables', 'GET', ['qr-ordering']),
        menu: allowed('menu/items', 'POST'),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
        menu: getResourceLabel(type, 'catalog'),
        tables: getResourceLabel(type, 'scheduling'),
      },
    },
  };
};
