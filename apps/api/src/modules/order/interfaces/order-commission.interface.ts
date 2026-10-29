// CH-10: the requests of OrderService's commission steps (order/commissions/),
// which took these fields positionally. Declarations only.
import type { BusinessId } from '@ocopus/domain';
import type { OrderItem, OrderPricing } from './order.interface';
import type { SalespeopleOnOrder } from './order-service.interface';

/** A catalog item's own commission terms. */
export interface CommissionCatalogItem {
  id: string;
  commissionType?: string;
  commissionValue?: number;
}

/** The lines a commission is worked out on. */
interface CommissionLines {
  businessId: BusinessId;
  orderItems: OrderItem[];
  catalogItems: CommissionCatalogItem[];
}

/** Appointments: the lines and the member who performed each. */
export interface PerformedCommissionRequest extends CommissionLines {
  performedBy: (string | null)[] | undefined;
}

/** RX-20: a sale's lines and who sold them. */
export interface SalesCommissionRequest extends CommissionLines {
  pricing: OrderPricing;
  sales: SalespeopleOnOrder | null;
}

/** What a re-price leaves on the order (`syncSalesCommissionsTx`). */
export interface CommissionResync {
  items?: OrderItem[];
  pricing: OrderPricing;
  status?: string;
}
