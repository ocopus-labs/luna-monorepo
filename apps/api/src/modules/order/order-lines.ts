// CH-10: OrderService's static line helpers (moved out of order.service.ts,
// unchanged; the service keeps each as a static alias).
import {
  isKitchenLine,
  orderUsesKitchen,
  resolveReadyToServe,
} from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { MenuResponse } from 'src/modules/menu';
import type { OrderAuditEntry, OrderItem } from './interfaces';
import type { ReadyToServeItem } from './interfaces/order-facade.interface';

export function kitchenStarted(item: OrderItem): boolean {
  return (
    item.status === 'preparing' ||
    item.status === 'served' ||
    !!item.prepStartedAt
  );
}

export function lineSentToKitchen(
  order: { auditTrail: unknown },
  item: OrderItem,
): boolean {
  if (!isKitchenLine(item)) return false;
  if ((item as { kotPrintedAt?: unknown }).kotPrintedAt) return true;
  if (kitchenStarted(item)) return true;
  const trail = (order.auditTrail ?? []) as OrderAuditEntry[];
  return trail.some(
    (e) =>
      (e.action === 'order.kot_printed' ||
        e.action === 'order.kot_reprinted') &&
      !Array.isArray((e.details as { lineIds?: unknown } | undefined)?.lineIds),
  );
}

export function readyToServeOf(
  menu: Pick<MenuResponse, 'categories'>,
  menuItem: ReadyToServeItem,
  orderType?: string | null,
): boolean {
  if (orderType !== undefined && !orderUsesKitchen(orderType)) return true;
  const category = menuItem.categoryId
    ? menu.categories.find((c) => c.id === menuItem.categoryId)
    : undefined;
  return resolveReadyToServe(menuItem, category);
}

export function underChargedStamp(
  offline: OfflineContext | undefined,
  lineIndex: number,
  line: { basePrice: number; modifierUnitPrice?: number },
): { offlineCapturedUnitPrice?: number } {
  if (!offline || offline.online) return {};
  // Only a price the server's own price book holds for the cited revision
  // (priceLinesForSync.underCharged): never the device's figure alone.
  const known = offline.underCharged?.get(lineIndex);
  if (known === undefined) return {};
  const charged = roundMoney(line.basePrice + (line.modifierUnitPrice ?? 0));
  return known < charged - 0.005
    ? { offlineCapturedUnitPrice: roundMoney(known) }
    : {};
}
