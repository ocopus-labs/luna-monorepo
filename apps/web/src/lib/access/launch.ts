import type { BusinessContext } from '@ocopus/client-core';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { kdsAccess, ordersAccess } from './orders-access';
import { posAccess } from './pos-access';
import type { LaunchAccess } from '$lib/pwa/launch';

/** What `/launch` may open in this business, from the capability set (pwa-brief §4.2). */
export function launchAccess(context: BusinessContext, set: UiCapabilitySet): LaunchAccess {
  const kds = kdsAccess(set).view;
  const finance = buildShellNav(context, set).groups.find((g) => g.id === 'finance');
  const financeHome = finance?.items.find((i) => i.visibility === 'shown')?.path ?? null;
  return {
    role: context.role,
    pos: posAccess(context, set).sell,
    orders: ordersAccess(context, set).read,
    kds,
    board: kds,
    financeHome,
  };
}
