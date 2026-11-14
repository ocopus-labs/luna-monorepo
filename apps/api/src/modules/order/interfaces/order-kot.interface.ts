// CH-10: what OrderService's KOT routes (order/kot/) need from it, bound per
// call (`kotDeps()`), so a spy on `withLockedOrder` still intercepts.
// Declarations only.
import type { UserId } from '@ocopus/domain';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type { OrderGateway } from '../order.gateway';
import type { PrismaService } from 'src/modules/prisma';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderAuditEntry, OrderItem } from './order.interface';
import type { OfflineKotPrint } from './order-service.interface';
import type { OrderStatusDeps } from './order-status.interface';

export interface OrderKotDeps {
  prisma: PrismaService;
  lifecycle: Pick<OrderLifecycleHooks, 'kotExtras'>;
  withLockedOrder: OrderStatusDeps['withLockedOrder'];
  /** CQ-2: `order:updated` after a print stamps lines, so the KDS shows the round. */
  gateway: Pick<OrderGateway, 'emitOrderUpdated'>;
}

/** When and how a KOT print is stamped (online now, or the device's time). */
export interface KotPrintMoment {
  /** The server's clock now, ISO. */
  now: string;
  /** The print time stamped on the lines (the device's, offline). */
  printedAt: string;
  offline?: OfflineContext;
  kot?: OfflineKotPrint;
}

/** The audit entry a KOT print appends. */
export interface KotAuditFacts {
  reprint: boolean;
  staffId: UserId;
  moment: KotPrintMoment;
  lines: readonly OrderItem[];
}

export type { OrderAuditEntry };
