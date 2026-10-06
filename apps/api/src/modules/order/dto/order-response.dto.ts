import type {
  OrderDiscountType,
  OrderPaymentStatus,
  OrderPriority,
  OrderSource,
  OrderStatus,
  OrderType,
} from '@ocopus/domain';

/**
 * Response shapes for the order money path, for the OpenAPI document only
 * (the services return Prisma rows; nothing here validates or transforms).
 * Money columns that are Prisma `Decimal`s serialise as strings ("12.50");
 * the `pricing` JSON holds plain numbers.
 */

export class OrderTaxBreakdownDto {
  regime: string;
  /** Tax per component (CGST, SGST, IGST, VAT…), keyed by component name. */
  componentTotals: Record<string, number>;
  totalTax: number;
}

export class OrderPricingDto {
  subtotal: number;
  /** Blended tax rate, percent. */
  taxRate: number;
  taxAmount: number;
  discountType?: OrderDiscountType;
  discountValue?: number;
  discountAmount: number;
  serviceCharge?: number;
  /** Service charge as a percent of subtotal, from business settings. */
  serviceChargeRate?: number;
  /** Delivery fee from the matched delivery zone (BE-24); added after tax. */
  deliveryFee?: number;
  total: number;
  taxBreakdown?: OrderTaxBreakdownDto;
}

export class OrderQuoteDeliveryZoneDto {
  zoneId: string;
  zoneName: string;
  estimatedMinutes?: number | null;
  minOrderAmount?: number | null;
}

export class OrderQuoteResponseDto {
  /** Server-side price of the cart; the client never supplies amounts. */
  pricing: OrderPricingDto;
  /** ISO 4217 code of the business currency. */
  currency: string;
  /** The delivery zone the pin matched (delivery orders with zones). */
  deliveryZone?: OrderQuoteDeliveryZoneDto | null;
}

export class OrderDto {
  id: string;
  orderNumber: string;
  invoiceNumber?: string | null;
  restaurantId: string;
  customerId?: string | null;
  tableId?: string | null;
  tableNumber?: string | null;
  staffId?: string | null;
  staffName?: string | null;
  orderSource: OrderSource;
  orderType: OrderType;
  status: OrderStatus;
  priority: OrderPriority;
  paymentStatus: OrderPaymentStatus;
  /** Decimal as a string, e.g. "120.00". */
  balanceDue: string;
  currency: string;
  /** Line items as stored on the order (JSON). */
  items: Record<string, unknown>[];
  pricing: OrderPricingDto;
  customerInfo: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export class CreateOrderResponseDto {
  message: string;
  order: OrderDto;
  /** True when an `idempotencyKey` retry returned the existing order. */
  idempotentReplay?: boolean;
}
