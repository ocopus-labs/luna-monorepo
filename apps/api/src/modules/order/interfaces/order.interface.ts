import type { MenuNameTranslations } from '@ocopus/domain';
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
  /**
   * i18n PR 4: the menu's Hindi / Marathi names when the line was placed
   * (guest orders), so the tracker, KDS and KOT show them; display only,
   * never priced. Staff orders get them filled at KOT/receipt time.
   */
  translations?: MenuNameTranslations;
  /**
   * CQ-20: the dish's veg / non-veg mark when the line was added
   * (`lineFoodMark`), for the KDS and KOT. Display only, never priced.
   * Absent = not marked (or an older line).
   */
  isVegetarian?: boolean;
  quantity: number;
  basePrice: number;
  totalPrice: number;
  /** CAT-9: the variant sold (its price is `basePrice`). */
  variantId?: string;
  /** CAT-9: the variant as sold: id, label (`M / Navy`) and SKU. */
  variant?: { id: string; label: string; sku?: string };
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
  /**
   * The item's configured rate (its own, else the regime default): the input
   * a re-price starts from. TAX-1: a rate rule (the apparel slab) may charge
   * another rate; the rate charged is `pricing.taxBreakdown.items[].taxRate`,
   * which every GST report, receipt and invoice must read.
   */
  taxRate?: number;
  /**
   * TAX-2: the line's price includes its tax (`true`) or not (`false`),
   * written when the business prices tax-inclusive or the item has its own
   * setting. Absent = the order's `taxContext.pricesIncludeTax`.
   */
  taxInclusive?: boolean;
  /**
   * CQ-16: the per-unit MRP when the line was sold (the variant's, else the
   * item's), so the bill prints "MRP" and "You saved" as at the sale.
   * Display only, never priced. Absent = no MRP (or an older line).
   */
  mrp?: number;
  categoryId?: string;
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
  /**
   * Ready to serve (no kitchen), resolved from the menu when the line was
   * added and never re-read: the line starts `ready` (a QR line when staff
   * accept the order), stays off the KOT, the KDS and station screens, and
   * never holds the order. Absent = the kitchen makes it.
   */
  readyToServe?: boolean;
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
  /**
   * OFF-03a: when a KOT first carried this line (device time for a KOT
   * printed offline). A void after it needs a manager offline (§4.5).
   */
  kotPrintedAt?: string;
  /** CQ-2: the KOT round the line first went out in (1 = the first ticket). */
  kotRound?: number;
  /**
   * CQ-8: on the cancelled part of a partial void, the line it was split off
   * (which kept its id at the rest). Its stock is that line's (waste after
   * prep is booked from what the line had posted).
   */
  splitFrom?: string;
  /**
   * OFF-06 (offline-write-brief §4.1 fallback): the unit price (item +
   * options) a device captured offline for a line the server re-priced UP.
   * Bounds the `offline_price_adjustment` write-off of a bill the guest paid
   * in full at the device's figure; cleared once written off.
   */
  offlineCapturedUnitPrice?: number;
  /**
   * RX-20: the line's own discount, taken off `totalPrice` (which stays the
   * gross line) before the order discount and the tax. Every re-price works
   * `amount` out again from `type`/`value` (`priceOrder`). CH-FX2: a fixed
   * one carries `basis` (the value as given, off that many units) once a
   * quantity change scaled it, so the next change scales from it exactly.
   */
  lineDiscount?: import('@ocopus/domain').AppliedLineDiscount & {
    basis?: { value: number; quantity: number };
  };
  /**
   * RX-20: who sold the line (a team member's user id), when not the
   * order's salesperson (`orders.sales_staff_id`). Id only; commission.
   */
  soldBy?: string;
  /**
   * RX-21: the scheme that took the most off the line, and every scheme's
   * share of it (`totalPrice` stays the gross line). Rewritten by every
   * re-price from the order's `pricing.promotionRules`.
   */
  promotionId?: string;
  promotions?: { id: string; name: string; amount: number }[];
}

export interface OrderPricing {
  /** Σ line amounts, net of RX-20 line discounts. */
  subtotal: number;
  /** RX-20: Σ line discounts (absent when none). */
  lineDiscountAmount?: number;
  /** RX-21: Σ what schemes took off (absent when none). */
  promotionAmount?: number;
  /** RX-21: the schemes that applied, with what each took off. */
  promotions?: import('@ocopus/domain').AppliedPromotion[];
  /** RX-21: the schemes the order is priced under (re-prices apply them). */
  promotionRules?: import('@ocopus/domain').PromotionRule[];
  /** RX-21: by line id, what schemes took off that line. */
  promotionLines?: Record<string, import('@ocopus/domain').LinePromotion>;
  taxRate: number;
  taxAmount: number;
  discountType?: 'percentage' | 'fixed';
  discountValue?: number;
  discountAmount: number;
  /** Points redeemed, in money (the loyalty discount line). */
  pointsDiscount?: number;
  serviceCharge?: number;
  /** Service charge as a percent of subtotal, from business settings. */
  serviceChargeRate?: number;
  /**
   * Delivery fee charged on a delivery order, from the matched delivery zone
   * (BE-24). Added after tax; carried through every re-price.
   */
  deliveryFee?: number;
  /**
   * CX5 (plan §4.13): the delivery fee is taxed at the principal supply's
   * rate. Carried through every re-price (`priceOrder` `deliveryFeeTaxed`).
   */
  deliveryFeeTaxed?: true;
  /** CX5: GST on the delivery fee, inside `taxAmount`. */
  deliveryFeeTax?: number;
  /** CX5: the rate the delivery fee was taxed at, percent. */
  deliveryFeeTaxRate?: number;
  total: number;
  taxBreakdown?: import('src/modules/tax').TaxBreakdown;
  /**
   * How tax was computed (regime + region + place of supply, or a flat rate),
   * so a re-price rebuilds the per-line breakdown. Absent on orders priced
   * before per-line tax: those re-price at their stored blended `taxRate`.
   */
  taxContext?: import('@ocopus/domain').TaxContext;
  /**
   * TAX-1: the rate-rule set, version and supply date that re-rated at least
   * one line (the apparel slab); those lines name the rule in
   * `taxBreakdown.items[].taxRule`. The order's own stamp is
   * `taxContext.taxRules`.
   */
  taxRules?: import('@ocopus/domain').AppliedTaxRules;
  /**
   * TAX-2: some line's price included its tax; `taxIncluded` is the tax
   * already inside the line prices (part of `taxAmount`).
   */
  taxInclusive?: true;
  taxIncluded?: number;
  /**
   * The coupon on the order (BE-CUS-28): its terms, so every re-price
   * recomputes the discount and re-checks the minimum. Server-written only.
   */
  coupon?: import('src/lib/loyalty').OrderCouponTerms;
  /**
   * Points paid on the bill (BE-CUS-01): a discount line after the coupon /
   * manual discount and before service charge and tax (D6). Server-written.
   */
  loyaltyRedemption?: import('src/modules/loyalty').OrderLoyaltyRedemption;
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
  /** Set when the line is a coupon (POS or online), not a manual discount. */
  couponId?: string;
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
