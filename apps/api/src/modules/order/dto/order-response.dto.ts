import { ApiProperty } from '@nestjs/swagger';
import { AGGREGATOR_CHANNELS, ORDER_TAX_REGIMES } from '@ocopus/domain';
import {
  BillSplitShareDto,
  DrawerWarningDto,
  LateCashDto,
  PaymentDto,
} from 'src/modules/payment';
import { AppliedPromotionDto, PromotionRuleDto } from 'src/lib/promotions';
import type {
  AggregatorChannel,
  OrderTaxRegime,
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

/** A coupon's terms as priced onto the order (BE-CUS-28). */
export class OrderCouponTermsDto {
  couponId: string;
  code: string;
  /** flat | percent | free_delivery */
  type: string;
  value: number;
  maxDiscount?: number | null;
  minOrderValue: number;
}

/** Points paid on the bill (BE-CUS-01); written by the server only. */
export class OrderLoyaltyRedemptionDto {
  customerId: string;
  points: number;
  /** Money taken off the bill. */
  value: number;
  /** Currency per point when redeemed. */
  rate: number;
  maxPctOfBill: number;
  seq: number;
}

export class OrderPricingDto {
  /** Σ line amounts, net of RX-20 line discounts. */
  subtotal: number;
  /**
   * RX-20: Σ line discounts, taken off before the order discount and the
   * tax (absent when no line has one). Gross = subtotal + this.
   */
  lineDiscountAmount?: number;
  /**
   * RX-21: Σ what schemes took off, before line discounts (absent when
   * none). Gross = subtotal + lineDiscountAmount + this.
   */
  promotionAmount?: number;
  /** RX-21: the schemes that applied, with what each took off. */
  promotions?: AppliedPromotionDto[];
  /** RX-21: the schemes the order is priced under (every re-price applies them). */
  promotionRules?: PromotionRuleDto[];
  /** Blended tax rate, percent. */
  taxRate: number;
  taxAmount: number;
  discountType?: OrderDiscountType;
  discountValue?: number;
  discountAmount: number;
  /** Points redeemed, in money: a discount line after the coupon / manual discount, before tax (D6). */
  pointsDiscount?: number;
  serviceCharge?: number;
  /** Service charge as a percent of subtotal, from business settings. */
  serviceChargeRate?: number;
  /** Delivery fee from the matched delivery zone (BE-24); added after tax. */
  deliveryFee?: number;
  total: number;
  taxBreakdown?: OrderTaxBreakdownDto;
  /** The coupon on the order, when one is applied. */
  coupon?: OrderCouponTermsDto;
  /** Points paid on the bill, when any. */
  loyaltyRedemption?: OrderLoyaltyRedemptionDto;
  /**
   * TAX-2: some line prices included their GST (tax-inclusive / MRP
   * pricing). Absent when every price excluded it.
   */
  taxInclusive?: boolean;
  /**
   * TAX-2: the part of `taxAmount` already inside the line prices; only
   * `taxAmount − taxIncluded` is added on top.
   */
  taxIncluded?: number;
}

/** What the till may offer in points for the attached customer (quote only). */
export class OrderQuoteLoyaltyDto {
  /** Redemption at the till is on (feature, programme and its switch). */
  enabled: boolean;
  balance: number;
  /** Currency per point. */
  rate: number;
  minimumRedemption: number;
  maxPctOfBill: number;
  oncePerDay: boolean;
  /** Once a day is on and the customer already redeemed today (business tz). */
  redeemedToday: boolean;
  /** Most points this bill takes (0 when below the minimum or redeemed today). */
  maxPoints: number;
  maxValue: number;
}

export class OrderQuoteDeliveryZoneDto {
  zoneId: string;
  zoneName: string;
  estimatedMinutes?: number | null;
  minOrderAmount?: number | null;
}

/** One cart line as the server priced it, in request order. */
export class OrderQuoteLineDto {
  /** Index of the line in the request's `items`. */
  lineIndex: number;
  menuItemId: string;
  /** The menu's name for the item. */
  name: string;
  quantity: number;
  /** The item's menu price, per unit. */
  basePrice: number;
  /** Menu price of the chosen options, per unit. */
  modifierUnitPrice: number;
  /** (basePrice + modifierUnitPrice) × quantity. */
  totalPrice: number;
  /** Tax rate applied to the line, percent. */
  taxRate: number;
  /** CQ-6A: the rate rule that set `taxRate` (e.g. the apparel slab's `in-apparel-62-gt`); absent = the item's own rate. */
  taxRule?: string;
  /** RX-20: what the line's own discount takes off `totalPrice` (absent = none). */
  lineDiscountAmount?: number;
  /** RX-21: the scheme that took the most off the line (absent = none). */
  promotionId?: string;
  /** RX-21: its name, as the till shows it. */
  promotionName?: string;
  /** RX-21: what schemes took off `totalPrice`, before the line discount. */
  promotionAmount?: number;
}

/** RX-22: one tier of a bill-value scheme, as a hint names it. */
export class PromotionHintTierDto {
  minSubtotal: number;
  @ApiProperty({ enum: ['percentage', 'fixed'] })
  type: 'percentage' | 'fixed';
  value: number;
}

/**
 * RX-22: "add N more to get …" for the till (`promotionHints`, the same
 * domain rule the offline till runs). Advisory only, never money.
 */
export class PromotionHintDto {
  promotionId: string;
  name: string;
  @ApiProperty({ enum: ['buy_x_get_y', 'n_for_price', 'bill_tier'] })
  kind: 'buy_x_get_y' | 'n_for_price' | 'bill_tier';
  /** Set schemes: matching units still to add. */
  addQty?: number;
  /** Bill tiers: value still to add (of the lines the tier covers). */
  addAmount?: number;
  /** `buy_x_get_y`: units of the set at `getPercent` % off (100 = free). */
  getQty?: number;
  getPercent?: number;
  /** `n_for_price`: the set is `bundleQty` for `bundlePrice`. */
  bundleQty?: number;
  bundlePrice?: number;
  /** `bill_tier`: the tier the bill reaches with `addAmount` more. */
  tier?: PromotionHintTierDto;
}

/** RX-20: one team member the till can name as the salesperson. */
export class SalespersonDto {
  /** The member's user id (what `salesStaffId` / `items[].soldBy` take). */
  userId: string;
  /** First name only, as the receipt prints it. */
  firstName: string;
  /** QA POS-8: the full name, so the till can tell two people apart. */
  name: string;
  /**
   * QA POS-8: sells at the till (owner, manager, staff). The accountant and
   * an HQ owner are listed for the orders filter and reports only.
   */
  sells: boolean;
  /**
   * On the team today. The till offers only active members; the orders
   * filter and reports also name former ones (suspended or removed).
   */
  active: boolean;
}

export class SalespeopleResponseDto {
  salespeople: SalespersonDto[];
}

export class OrderQuoteResponseDto {
  /** Server-side price of the cart; the client never supplies amounts. */
  pricing: OrderPricingDto;
  /** ISO 4217 code of the business currency. */
  currency: string;
  /** Each line as priced from the menu. */
  lines: OrderQuoteLineDto[];
  /** The delivery zone the pin matched (delivery orders with zones). */
  deliveryZone?: OrderQuoteDeliveryZoneDto | null;
  /** Points on offer for `customerId` (loyalty feature on). */
  loyalty?: OrderQuoteLoyaltyDto;
  /**
   * AG-02: the server's tax treatment for this cart. `ecom_9_5` (an app
   * order): no GST is charged; show `taxNote` in place of the GST lines.
   */
  @ApiProperty({ enum: ORDER_TAX_REGIMES, required: false })
  taxRegime?: OrderTaxRegime;
  /** AG-03: "Tax paid by Swiggy (9(5))" on a 9(5) quote; null otherwise. */
  taxNote?: string | null;
  /** RX-22: what the cart is one step short of (absent = nothing). */
  promotionHints?: PromotionHintDto[];
}

export class OrderDto {
  id: string;
  orderNumber: string;
  /** BE-ORD-11: the day's call number (1, 2, 3 …); null on older orders. */
  dailyNumber?: number | null;
  /** Business-timezone date (YYYY-MM-DD) of the daily number. */
  businessDay?: string | null;
  invoiceNumber?: string | null;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  customerId?: string | null;
  tableId?: string | null;
  tableNumber?: string | null;
  staffId?: string | null;
  staffName?: string | null;
  /** RX-20: the sale's salesperson (a team member's user id); null when none. */
  salesStaffId?: string | null;
  orderSource: OrderSource;
  /** AG-02: the delivery app of an `aggregator` order; null otherwise. */
  @ApiProperty({ enum: AGGREGATOR_CHANNELS, required: false, nullable: true })
  channel?: AggregatorChannel | null;
  /** AG-02: the app's own order id (normalised, no `#`); null otherwise. */
  externalOrderId?: string | null;
  /**
   * AG-02: `ecom_9_5` when the e-commerce operator pays the GST (s.9(5)):
   * the order has no output GST and no tax invoice number.
   */
  @ApiProperty({ enum: ORDER_TAX_REGIMES, required: false })
  taxRegime?: OrderTaxRegime;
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
  /**
   * Target time for the kitchen (BE-DR-05): from `estimatedMinutes`, else the
   * longest line `preparationTime`, else 15 minutes after creation. Null on
   * orders created before the default existed and on QR/online orders.
   */
  estimatedCompletionTime?: Date | null;
  /** When the order was completed; the BE-ORD-02 filter reads this. */
  actualCompletionTime?: Date | null;
  /**
   * BE-OO-28: staff hints on a QR order (`firstOrderOnTable`, `newDevice`,
   * `farFromStore`, `repeatRejectedDevice`, `tableNotSeated`). Hints only;
   * [] on other orders.
   */
  riskFlags: string[];
  createdAt: Date;
  updatedAt: Date;
}

/** One `auditTrail` entry, with the actor's name resolved (BE-ORD-04). */
export class OrderAuditEntryDto {
  action: string;
  /** A user id, or `customer` / `system` / a gateway name for non-staff. */
  performedBy: string;
  /**
   * Display name for `performedBy`: the user's name, "Customer", "System",
   * the gateway ("Razorpay"), or null for a user that no longer exists.
   */
  performedByName: string | null;
  performedAt: string;
  details?: Record<string, unknown>;
}

/**
 * The table an order carries (`ORDER_TABLE_FIELDS`): display fields only,
 * never the QR token, the QR image or the session's PIN.
 */
export class OrderTableDto {
  id: string;
  tableNumber: string;
  displayName: string;
  capacity: number;
  status: string;
}

/** The order on `GET …/orders/:orderId` and `GET …/orders/by-number/:n`. */
export class OrderDetailDto extends OrderDto {
  auditTrail: OrderAuditEntryDto[];
  timestamps: Record<string, unknown>;
  /** Payment rows on the order (Prisma rows; Decimals as strings). */
  payments: Record<string, unknown>[];
  table?: OrderTableDto | null;
  staff?: { id: string; name: string | null; email: string } | null;
}

export class OrderDetailResponseDto {
  order: OrderDetailDto;
}

/** `PATCH …/orders/:orderId/loyalty-redemption` and `…/coupon`. */
export class OrderPromotionResponseDto {
  order: OrderDto;
}

/**
 * `GET …/orders/counts` (perf PR 2): the Orders badges, one statement.
 */
export class OrderCountsResponseDto {
  /** Orders waiting for a staff accept (QR / online). */
  pendingApproval: number;
  /** Orders the kitchen is working on (active, preparing, ready, serving). */
  open: number;
  /**
   * Orders with an offline review item still open (last 30 days). Null for
   * roles that can't open Orders › Offline review (below MANAGER).
   */
  offlineReview: number | null;
}

/** `GET …/orders`. */
export class OrderListResponseDto {
  orders: OrderDto[];
  /** Matching orders across all pages. */
  total: number;
}

/**
 * BE-ORD-01: aggregate over every order matching the `GET …/orders` filters
 * (not just one page). Money is a number rounded to 2 dp in the business
 * currency.
 */
export class OrderSummaryDto {
  /** Matching orders, any status (equals the list `total`). */
  count: number;
  /**
   * Matching orders that were invoiced: `completed` with payment status
   * `paid`, `partially_refunded` or `refunded`. Gross, refunds and net are
   * over these.
   */
  revenueOrders: number;
  /**
   * Sum of `pricing.total` over the revenue orders. Money fields are only
   * sent to MANAGER+ and ACCOUNTANT (Q33, BE-ORD-09); absent for STAFF.
   */
  gross?: number;
  /**
   * Credit-note value of their COMPLETED refunds (pending/failed gateway
   * refunds don't count), capped per order at its total.
   */
  refunds?: number;
  /**
   * `gross − refunds`. Equals the stats "net revenue" for the same orders
   * (a fully refunded order nets to 0).
   */
  net?: number;
}

export class OrderSummaryResponseDto {
  summary: OrderSummaryDto;
}

/** UI-4d: one business day of `GET …/orders/activity`. */
export class OrderActivityDayDto {
  /** `YYYY-MM-DD` in the business time zone. */
  date: string;
  /** Orders placed that day, cancelled ones left out. */
  orders: number;
  /** Orders placed that day and cancelled since. */
  cancelled: number;
}

/** UI-4d: one hour of the business's clock in `GET …/orders/activity`. */
export class OrderActivityHourDto {
  /** 0–23. */
  hour: number;
  /** Orders placed in that hour over the window, cancelled ones left out. */
  orders: number;
}

/**
 * UI-4d `GET …/orders/activity`: how busy the outlet was. Counts only (every
 * orders reader), by when an order was placed, in the business time zone.
 */
export class OrderActivityResponseDto {
  from: string;
  to: string;
  timeZone: string;
  /** Every day of the window, oldest first, zero days included. */
  days: OrderActivityDayDto[];
  /**
   * All 24 hours, summed over the window; null when the plan doesn't include
   * `full-analytics` (the peak-hours gate).
   */
  hours: OrderActivityHourDto[] | null;
}

/** `GET …/orders/stats` for a day or period (orders by created time). */
export class OrderStatsDto {
  totalOrders: number;
  activeOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  /**
   * Net sales (analytics-brief M1): bills settled in the window minus refunds
   * made in it, business currency; equals the home and the GST page.
   * Revenue fields are only sent to MANAGER+ and ACCOUNTANT (Q33,
   * BE-ORD-09); absent for STAFF.
   */
  totalRevenue?: number;
  /** Average bill (M9): gross sales ÷ bills; 0 with no bills. */
  averageOrderValue?: number;
}

export class OrderStatsResponseDto {
  stats: OrderStatsDto;
}

/** BE-44: a refund made through the gateway while rejecting an order. */
export class RejectionRefundDto {
  paymentId: string;
  /** Major units, the payment's currency. */
  amount: number;
  gateway: 'razorpay' | 'stripe';
  /** Already recorded by an earlier reject of the same order. */
  replay: boolean;
}

export class RejectOrderResponseDto {
  message: string;
  order: OrderDto;
  /** Present when the order was prepaid and refunded before cancelling. */
  refunds?: RejectionRefundDto[];
  /**
   * BE-OO-29: this spam reject was the third on the table within an hour, so
   * QR ordering on the table is now paused (`table.qrPausedAt`).
   */
  tableQrPaused?: boolean;
}

/** ORD-3: what an instant sale (`settle`) recorded with its order. */
export class InstantSaleResultDto {
  /** One row per tender, in request order. */
  payments: PaymentDto[];
  /** Cash change due back over the cash tenders. */
  change?: number;
  /** Cash tenders only (BE-FIN-24): false when the cash reached no drawer. */
  drawerRecorded?: boolean;
  /** Present when `drawerRecorded` is false and the business uses drawers. */
  drawerWarning?: DrawerWarningDto;
  /** QA P0-3: a manager's `lateCash` landed in this closed drawer session. */
  lateCash?: LateCashDto;
}

export class CreateOrderResponseDto {
  message: string;
  order: OrderDto;
  /** True when an `idempotencyKey` retry returned the existing order. */
  idempotentReplay?: boolean;
  /**
   * ORD-3: present on the request that made an instant sale (not on a
   * replay, whose `order` is already paid and completed).
   */
  sale?: InstantSaleResultDto;
}

/** Body of a 400 `ORDER_ITEM_INVALID`: which line broke the cart contract. */
export class OrderItemInvalidDetailsDto {
  reason:
    | 'item_not_found'
    | 'item_unavailable'
    | 'item_price_changed'
    | 'combo_component_unavailable'
    | 'option_unknown'
    | 'option_unavailable'
    | 'option_price_changed'
    | 'option_duplicate'
    | 'group_min_selections'
    | 'group_max_selections';
  lineIndex?: number;
  menuItemId?: string;
  optionId?: string;
  groupId?: string;
}

export class OrderLineTranslationDto {
  name: string;
}

/** i18n PR 4: a line's names in Hindi / Marathi (display only). */
export class OrderLineTranslationsDto {
  hi?: OrderLineTranslationDto;
  mr?: OrderLineTranslationDto;
}

export class KotItemDto {
  id: string;
  menuItemId: string;
  name: string;
  /** i18n PR 4: the menu's Hindi / Marathi name; a printer in that language prints it. */
  translations?: OrderLineTranslationsDto;
  /** CQ-20: the dish's veg (`true`) / non-veg (`false`) mark as sold; absent = not marked. */
  isVegetarian?: boolean;
  quantity: number;
  status: string;
  /** Options as stored on the order line. */
  modifiers?: Record<string, unknown>;
  /**
   * The menu category the line was sold from: a till routes the line to the
   * printer of every kitchen station whose `categoryIds` hold it (TAURI-05).
   */
  categoryId?: string | null;
}

export class KotPayloadDto {
  orderNumber: string;
  /** BE-ORD-11 call number; null on older orders. */
  dailyNumber?: number | null;
  tableNumber?: string | null;
  /**
   * BE-OO-26: the table session's 4-digit QR PIN, on dine-in KOTs when the
   * business has `ordering.qrTablePin` on. Print it for the diners.
   */
  tableQrPin?: string;
  staffName?: string | null;
  orderType: string;
  /** AG-03: `aggregator` puts "SWIGGY #4521" on the ticket header. */
  orderSource?: string;
  @ApiProperty({ enum: AGGREGATOR_CHANNELS, required: false, nullable: true })
  channel?: AggregatorChannel | null;
  externalOrderId?: string | null;
  /**
   * The kitchen lines on this ticket (not cancelled, not ready to serve):
   * a print, only the ones new to the kitchen; a reprint, all of them.
   */
  items: KotItemDto[];
  createdAt: Date;
  printedAt: string;
  /** Set on a reprint. */
  reprintedAt?: string;
  isReprint: boolean;
  /**
   * CQ-2: the order's KOT round this ticket belongs to (1 = the first). A
   * print carries only the round's new lines; a reprint every line, with
   * the latest round.
   */
  round: number;
}

export class KotPrintResponseDto {
  message: string;
  kot: KotPayloadDto;
}

export class OrderReceiptBusinessDto {
  name: string;
  /** Cloudinary URL of the business logo, when it has one. */
  logo?: string;
  address?: string;
  phone?: string;
  gstin?: string;
  /** CQ-16: a food business's 14-digit FSSAI licence/registration number; absent otherwise. */
  fssai?: string;
}

/** CQ-16: the customer on the bill: name and the last four phone digits only. */
export class OrderReceiptCustomerDto {
  name: string;
  phoneLast4?: string;
}

export class OrderReceiptOrderDto {
  id: string;
  orderNumber: string;
  /** BE-ORD-11 call number; null on older orders. */
  dailyNumber: number | null;
  /**
   * Null on an app order under s.9(5): the operator issues the tax invoice,
   * so the restaurant's series never numbers it.
   */
  invoiceNumber: string | null;
  /** D10: the tax invoice date; null until the order is fully paid. */
  @ApiProperty({ type: Date, nullable: true, required: false })
  invoicedAt?: Date | null;
  /**
   * OFF-05a: the time of supply when earlier than the invoice date (money a
   * device took offline, invoiced at sync); null otherwise. Printed as
   * "Date of supply" when its day differs from the invoice date.
   */
  @ApiProperty({ type: Date, nullable: true, required: false })
  suppliedAt?: Date | null;
  /**
   * RX-19: the tax invoice number to print as a Code 128 barcode at the foot
   * of the bill (a retail business's invoices), scanned back by the return
   * sheet. Absent otherwise.
   */
  invoiceBarcode?: string;
  /**
   * QA-F1 (RCP-1): `tax_invoice` (a GST-registered seller's invoiced sale,
   * CGST Rule 46: print "Tax invoice", HSN and rates), `bill_of_supply` (a
   * composition dealer, Rule 49), or null (no GST document).
   */
  @ApiProperty({
    enum: ['tax_invoice', 'bill_of_supply'],
    nullable: true,
    required: false,
  })
  documentKind?: 'tax_invoice' | 'bill_of_supply' | null;
  /**
   * QA-F1 (RCP-3): the bill was put on the customer's account (RX-31): the
   * date it is due (`YYYY-MM-DD`). Null otherwise.
   */
  @ApiProperty({ type: String, nullable: true, required: false })
  dueDate?: string | null;
  orderType: string;
  status: string;
  paymentStatus: string;
  tableNumber: string | null;
  staffName: string | null;
  /** RX-20: the sale's salespeople by first name; absent when none. */
  salespeople?: string[];
  /** CQ-16: the customer attached to the bill; absent when none. */
  customer?: OrderReceiptCustomerDto;
  currency: string;
  createdAt: Date;
  /** AG-03: the app and its order id, for the bill header; null on other orders. */
  @ApiProperty({ enum: AGGREGATOR_CHANNELS, required: false, nullable: true })
  channel?: AggregatorChannel | null;
  externalOrderId?: string | null;
  @ApiProperty({ enum: ORDER_TAX_REGIMES, required: false })
  taxRegime?: OrderTaxRegime;
}

export class OrderReceiptLineDto {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  /** Chosen option names: size, spice level, add-ons. */
  modifiers: string[];
  removals: string[];
  specialInstructions?: string;
  /** i18n PR 4: the menu's Hindi / Marathi name (the bill's local line). */
  translations?: OrderLineTranslationsDto;
  /** RX-20: what the line's own discount took off `totalPrice`. */
  lineDiscount?: number;
  /** RX-21: the scheme on the line (the one that took the most off). */
  promotionName?: string;
  /** RX-21: what schemes took off `totalPrice`. */
  promotionAmount?: number;
  /** QA-F1 (RCP-1): the line's HSN/SAC on a tax invoice. */
  hsn?: string;
  /** QA-F1 (RCP-1): the GST rate charged on the line (percent), on a tax invoice. */
  taxRate?: number;
  /** CQ-6A: the rate rule that set `taxRate` (the apparel slab), on a tax invoice; absent = the item's own rate. */
  taxRule?: string;
  /** CQ-16: the per-unit MRP kept at the sale, when above the price charged. */
  mrp?: number;
}

/** QA-F1 (RCP-1): one head (CGST, SGST, IGST, cess) at one GST rate. */
export class OrderReceiptGstHeadDto {
  name: string;
  /** The head's own rate, percent (CGST 2.5 at 5 %). */
  rate: number;
  amount: number;
}

/** QA-F1 (RCP-1, CGST Rule 46): the taxable value and heads at one GST rate. */
export class OrderReceiptGstRateDto {
  /** Total GST rate, percent. */
  rate: number;
  taxableValue: number;
  components: OrderReceiptGstHeadDto[];
  tax: number;
}

export class OrderReceiptDiscountDto {
  type: OrderDiscountType;
  value: number;
  amount: number;
  code?: string;
  reason?: string;
}

export class OrderReceiptTaxLineDto {
  /** CGST, SGST, IGST, VAT, … */
  name: string;
  amount: number;
}

/** TAX-2: the tax inside a bill's prices. */
export class OrderReceiptTaxInclusiveDto {
  /** Σ taxable value of the lines (and a taxed delivery fee). */
  taxableValue: number;
  /** Tax already inside the line prices. */
  taxIncluded: number;
  /** Tax added on top of the prices (tax-exclusive lines, a taxed fee). */
  taxAdded: number;
}

export class OrderReceiptPricingDto {
  /** Σ lines, net of RX-20 line discounts. */
  subtotal: number;
  /** RX-20: Σ line discounts (absent when none). */
  lineDiscountAmount?: number;
  /** RX-21: Σ what schemes took off (absent when none). */
  promotionAmount?: number;
  discountAmount: number;
  /** Points redeemed, in money (its own receipt line). */
  pointsDiscount: number;
  /** Points redeemed (0 when none). */
  pointsRedeemed: number;
  /** The coupon code when the discount is a coupon. */
  couponCode: string | null;
  serviceCharge: number;
  deliveryFee: number;
  taxAmount: number;
  /** The server's GST lines; empty when tax is a flat rate. */
  taxLines: OrderReceiptTaxLineDto[];
  /**
   * AG-03: printed in place of the GST lines on an app order: "GST payable
   * by Swiggy (e-commerce operator) under section 9(5)". Null otherwise.
   * Wording is a placeholder for the CA to confirm.
   */
  taxNote?: string | null;
  /**
   * TAX-2: some line prices included their GST. Show the taxable value and
   * `taxLines` as what the total contains, and only `taxAdded` on top.
   * Null when every price excluded the tax.
   */
  @ApiProperty({
    type: OrderReceiptTaxInclusiveDto,
    nullable: true,
    required: false,
  })
  taxInclusive?: OrderReceiptTaxInclusiveDto | null;
  /**
   * QA-F1 (RCP-1): on a tax invoice, the taxable value and each head's rate
   * and amount per GST rate (CGST Rule 46). Empty otherwise.
   */
  @ApiProperty({ type: [OrderReceiptGstRateDto], required: false })
  gstSummary?: OrderReceiptGstRateDto[];
  /** CQ-16 (retail): what the bill saved against the MRPs; absent when nothing. */
  youSaved?: number;
  total: number;
}

/** RX-48: what a store credit or gift voucher payment left (never a code). */
export class OrderReceiptStoredValueDto {
  /** `wallet` (store credit) or `voucher` (gift voucher). */
  kind: string;
  /** `GV-0003` for a voucher. */
  voucherNumber?: string;
  /** What is left on the wallet or voucher after this payment. */
  balanceAfter: number;
}

export class OrderReceiptPaymentDto {
  id: string;
  paymentNumber: string;
  method: string;
  status: string;
  amount: number;
  refundedAmount: number;
  tipAmount?: number;
  cashReceived?: number;
  change?: number;
  transactionReference?: string;
  receiptNumber?: string;
  /**
   * QA P2-1: on a split bill, the share this payment covers (its items or
   * part, its subtotal, service charge, each tax component and total), for
   * the split's own receipt.
   */
  split?: BillSplitShareDto;
  /** RX-48: the wallet or voucher this payment spent and what it left. */
  storedValue?: OrderReceiptStoredValueDto;
  createdAt: Date;
}

export class OrderReceiptTotalsDto {
  /** Paid towards the order before refunds. */
  paid: number;
  refunded: number;
  /** Money held now (paid minus refunds). */
  netPaid: number;
  tips: number;
  balanceDue: number;
}

/** RX-24: the IRP e-invoice printed on a B2B tax invoice. */
export class OrderReceiptEinvoiceDto {
  irn: string;
  ackNo: string | null;
  /** India time, `25-10-2026 15:18`. */
  ackDate: string | null;
  /** The IRP's signed QR (JWT), printed as a QR code; null = IRN only. */
  signedQrCode: string | null;
}

/** RX-25: the e-way bill printed on a tax invoice. */
export class OrderReceiptEwayBillDto {
  /** The portal's 12-digit number. */
  number: string;
  /** India time, `25-10-2026 15:18`. */
  date: string | null;
  /** India time; null while only Part-A exists. */
  validUntil: string | null;
}

/** CQ-26: the points the bill earned and the customer's balance right after. */
export class OrderReceiptLoyaltyDto {
  pointsEarned: number;
  pointsBalance: number;
}

/**
 * The whole bill and every payment on it (BE-POS-07). No customer contact
 * data; `einvoice.signedQrCode` carries the buyer GSTIN as the IRP signed it
 * (printed on the invoice, CGST Rule 48(4)).
 */
export class OrderReceiptDto {
  business: OrderReceiptBusinessDto;
  order: OrderReceiptOrderDto;
  lines: OrderReceiptLineDto[];
  discounts: OrderReceiptDiscountDto[];
  pricing: OrderReceiptPricingDto;
  payments: OrderReceiptPaymentDto[];
  totals: OrderReceiptTotalsDto;
  /** RX-24: present once the IRP issued this invoice's IRN (not cancelled). */
  @ApiProperty({
    type: OrderReceiptEinvoiceDto,
    nullable: true,
    required: false,
  })
  einvoice?: OrderReceiptEinvoiceDto | null;
  /** RX-25: present once the portal issued this invoice's e-way bill (not cancelled). */
  @ApiProperty({
    type: OrderReceiptEwayBillDto,
    nullable: true,
    required: false,
  })
  ewayBill?: OrderReceiptEwayBillDto | null;
  /** CQ-26: present when the bill earned loyalty points (points only, no customer data). */
  @ApiProperty({
    type: OrderReceiptLoyaltyDto,
    nullable: true,
    required: false,
  })
  loyalty?: OrderReceiptLoyaltyDto | null;
}

export class OrderReceiptResponseDto {
  receipt: OrderReceiptDto;
}
