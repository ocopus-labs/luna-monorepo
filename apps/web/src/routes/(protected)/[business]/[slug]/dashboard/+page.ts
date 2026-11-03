import { getResourceLabel, uiCapabilities } from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * What the business home may show (analytics-brief §4, §6.1), read from the
 * caller's evaluated capability set (`home.*`), so the manifest never
 * reaches a client.
 *
 *  - `home` (operational, every member) is always read;
 *  - `money` gates `analytics/overview`: STAFF never request it (ANL-FR-38),
 *    so no money value reaches their network log;
 *  - each "Now" link only when the caller can open the page behind it.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { home: null };
  const { allowed } = uiCapabilities(data.capabilities);
  const type = data.context.business.type;
  return {
    home: {
      money: allowed('home.money'),
      setup: allowed('home.setup'),
      newOrder: allowed('home.newOrder'),
      assistant: allowed('home.assistant'),
      // UI-4h: the items tile's "Top items" link (the analytics page).
      analytics: allowed('analytics.sales'),
      reports: {
        gst: allowed('gst.summary'),
        exports: allowed('exports.accounting'),
      },
      links: {
        orders: allowed('home.orders'),
        kitchen: allowed('home.kitchen'),
        tables: allowed('home.tables'),
        drawer: allowed('home.drawer'),
        openDrawer: allowed('home.openDrawer'),
        approvals: allowed('home.approvals'),
        inventory: allowed('home.inventory'),
        transfers: allowed('home.transfers'),
        reservations: allowed('home.reservations'),
        team: allowed('home.team'),
        qr: allowed('home.qr'),
        menu: allowed('home.menu'),
      },
      labels: {
        orders: getResourceLabel(type, 'operations'),
        menu: getResourceLabel(type, 'catalog'),
        tables: getResourceLabel(type, 'scheduling'),
      },
    },
  };
};
