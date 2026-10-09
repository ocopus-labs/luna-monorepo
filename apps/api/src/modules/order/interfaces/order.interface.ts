export interface OrderCustomerInfo {
  name?: string;
  phone?: string;
  email?: string;
  address?: {
    street?: string;
    city?: string;
    state?: string;
    postalCode?: string;
  };
}

export interface OrderItemModifier {
  id: string;
  name: string;
  price: number;
}

export type CancellationReason =
  | 'customer_changed_mind'
  | 'out_of_stock'
  | 'wrong_item'
  | 'kitchen_error'
  | 'other';

export interface OrderItem {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
  totalPrice: number;
  modifiers?: {
    size?: OrderItemModifier;
    spiceLevel?: OrderItemModifier;
    preparation?: string[];
    addOns?: OrderItemModifier[];
    removals?: string[];
    specialInstructions?: string;
  };
  taxCode?: string;
  taxCategory?: string;
  taxRate?: number;
  categoryId?: string;
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
  cancellationReason?: CancellationReason;
  cancellationNote?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  /**
   * What one unit of the line takes from stock, pinned when the line is
   * first committed (inventory-brief §8, recipe version pinning). Absent
   * until then, or when inventory isn't consuming.
   */
  stock?: import('src/lib/inventory').StockSnapshot;
  /** Sold over an out-of-stock state on POS after a confirm (audited, D5). */
  stockOverride?: boolean;
  /** Cancelled once the kitchen had started it: its stock is waste (D3). */
  cancelledAfterPrep?: boolean;
  /** When the kitchen first moved the line out of `pending` (D3). */
  prepStartedAt?: string;
}

export interface OrderPricing {
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  discountType?: 'percentage' | 'fixed';
  discountValue?: number;
  discountAmount: number;
  serviceCharge?: number;
  /** Service charge as a percent of subtotal, from business settings. */
  serviceChargeRate?: number;
  /**
   * Delivery fee charged on a delivery order, from the matched delivery zone
   * (BE-24). Added after tax; carried through every re-price.
   */
  deliveryFee?: number;
  total: number;
  taxBreakdown?: import('src/modules/tax/interfaces').TaxBreakdown;
  /**
   * How tax was computed (regime + region + place of supply, or a flat rate),
   * so a re-price rebuilds the per-line breakdown. Absent on orders priced
   * before per-line tax: those re-price at their stored blended `taxRate`.
   */
  taxContext?: import('src/modules/tax/utils/order-pricing').TaxContext;
}

export interface OrderTimestamps {
  placedAt: string;
  confirmedAt?: string;
  preparingAt?: string;
  readyAt?: string;
  servingAt?: string;
  completedAt?: string;
  cancelledAt?: string;
}

export interface OrderDiscount {
  id: string;
  code?: string;
  type: 'percentage' | 'fixed';
  value: number;
  amount: number;
  reason?: string;
  /** The manager whose PIN approved a discount above the STAFF cap. */
  approvedBy?: string;
}

export interface OrderAuditEntry {
  action: string;
  performedBy: string;
  performedAt: string;
  details?: Record<string, unknown>;
}

// Order vocabularies live in @ocopus/domain (shared with the web app).
export type {
  OrderType,
  OrderStatus,
  OrderPaymentStatus as PaymentStatus,
  OrderPriority,
} from '@ocopus/domain';
