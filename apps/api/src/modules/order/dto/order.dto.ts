import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  IsInt,
  IsUUID,
  ValidateNested,
  Min,
  Max,
  MaxLength,
  ArrayMinSize,
  ArrayMaxSize,
  Length,
  Matches,
  IsIn,
  IsBoolean,
  IsISO8601,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { OrderType, OrderPriority } from '../interfaces';
import {
  AGGREGATOR_CHANNELS,
  EXTERNAL_ORDER_ID_MAX_LENGTH,
  STAFF_ORDER_SOURCES,
  type AggregatorChannel,
  type StaffOrderSource,
  ORDER_DISCOUNT_TYPES,
  ORDER_PAYMENT_STATUSES,
  ORDER_STATUSES,
  ORDER_ITEM_CANCEL_REASONS,
  ORDER_ITEM_STATUSES,
  ORDER_PRIORITIES,
  ORDER_TYPES,
  SETTABLE_ORDER_ITEM_STATUSES,
  SETTABLE_ORDER_STATUSES,
  TABLE_SEAT_CHOICES,
  type TableSeatChoice,
  CARD_APPROVAL_CODE_PATTERN,
  CARD_LAST4_PATTERN,
  INSTANT_SALE_MAX_TENDERS,
  ORDER_PAYMENT_METHODS,
  UPI_REFERENCE_PATTERN,
  type OrderPaymentMethod,
} from '@ocopus/domain';
import { DeliveryLocationDto } from 'src/lib/orders/delivery-location.dto';
import { DeliveryFeeOverrideDto } from 'src/lib/orders/delivery-fee-override.dto';

export class OrderCustomerAddressDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  street?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;
}

export class OrderCustomerInfoDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OrderCustomerAddressDto)
  address?: OrderCustomerAddressDto;
}

/**
 * An option picked on a line: the menu option's `id`, copied with its `name`
 * and `price`. The server charges the menu's price; a `price` that differs is
 * a 400 (`ORDER_ITEM_INVALID`, reason `option_price_changed`) so a stale cart
 * is caught rather than silently re-priced.
 */
export class OrderItemModifierDto {
  @IsString()
  @MaxLength(100)
  id: string;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsNumber()
  price: number;
}

export class ItemModifiersDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => OrderItemModifierDto)
  size?: OrderItemModifierDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => OrderItemModifierDto)
  spiceLevel?: OrderItemModifierDto;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preparation?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemModifierDto)
  addOns?: OrderItemModifierDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  removals?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  specialInstructions?: string;
}

/**
 * One cart line. Charged from the menu: the stored name, unit price and
 * option prices are the menu's. `basePrice` must equal the item's current
 * price (a mismatch is a 400 `ORDER_ITEM_INVALID`, reason
 * `item_price_changed`).
 */
/** RX-20: a discount on one order line. */
export class LineDiscountDto {
  @IsIn(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;
}

export class OrderItemDto {
  @IsString()
  @MaxLength(100)
  menuItemId: string;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity: number;

  @IsNumber()
  @Min(0)
  basePrice: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => ItemModifiersDto)
  modifiers?: ItemModifiersDto;

  /**
   * CAT-9: the variant sold. Required when the item has variants (else a
   * 400 `ORDER_ITEM_INVALID` `variant_required`); `basePrice` is then the
   * variant's price.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  variantId?: string;

  /**
   * POS only: sell this line although stock says it is out (the cashier
   * confirmed). Without it an out line is a 409 `ITEM_OUT_OF_STOCK` with
   * `overridable: true`. Audited on the line and its ledger rows.
   */
  @IsOptional()
  @IsBoolean()
  stockOverride?: boolean;

  /**
   * RX-20: a discount on this line alone, before the order discount and the
   * tax. A percentage (≤ 100) of the line, or an amount off it (≤ the line);
   * else 400 `LINE_DISCOUNT_INVALID`. Counts toward the STAFF cap with the
   * order discount (`billDiscountForApproval`). Only when the sale is rung up
   * (create / quote); a later round can't carry one
   * (`LINE_DISCOUNT_CREATE_ONLY`).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => LineDiscountDto)
  discount?: LineDiscountDto;

  /**
   * RX-20: who sold this line, when not the order's `salesStaffId`: a team
   * member's **user id** (an active member of this business, else 400
   * `SALESPERSON_INVALID`). Create / quote only.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  soldBy?: string;
}

export class DiscountDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsIn(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class LoyaltyRedemptionInputDto {
  @IsInt()
  @Min(1)
  @Max(10000000)
  points: number;
}

/**
 * POST /orders/quote — price a cart without creating anything. Same item and
 * discount shapes as CreateOrderDto; tax and service charge come from the
 * business, exactly as on create.
 */
export class QuoteOrderDto {
  @IsOptional()
  @IsIn(ORDER_TYPES)
  orderType?: OrderType;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;

  /**
   * RX-20: the sale's salesperson, a team member's **user id** (an active
   * member of this business, else 400 `SALESPERSON_INVALID`). Their
   * commission is earned on the lines they sold.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  salesStaffId?: string;

  /**
   * Delivery orders: the customer's map pin. With delivery zones set up it is
   * required, must fall in a zone, and the zone's fee is added (BE-24).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  deliveryLocation?: DeliveryLocationDto;

  /**
   * BE-DLV-07: a manager's delivery fee (MANAGER+, else 403
   * DELIVERY_FEE_OVERRIDE_FORBIDDEN). Replaces the zone/band fee and lets an
   * out-of-area, unpinned or below-minimum delivery through; audited.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryFeeOverrideDto)
  deliveryFeeOverride?: DeliveryFeeOverrideDto;

  /**
   * A manager's approval for a discount above the STAFF cap
   * (`POST /business/:businessId/manager-approvals`). Single use, two minutes,
   * valid for this exact discount and this cashier (BE-POS-03).
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;

  /**
   * Pay part of the bill with points (customers-brief §5.3, BE-CUS-01). The
   * server prices it (points × the programme rate), caps it, and spends the
   * points inside the order transaction. Needs `customerId` and the
   * `loyalty` feature.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => LoyaltyRedemptionInputDto)
  loyaltyRedemption?: LoyaltyRedemptionInputDto;

  /**
   * A coupon code (BE-CUS-27), validated and priced by the server and
   * redeemed inside the order transaction. Can't be combined with
   * `discount` (409 `COUPON_DISCOUNT_LOCKED`). Needs the `coupons` feature.
   */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  couponCode?: string;

  /**
   * AG-02: `aggregator` for an order a delivery app (Swiggy, Zomato) took,
   * keyed in at the till; absent or `pos` for a till order. The server
   * derives the tax treatment from it (section 9(5): no GST charged by the
   * restaurant), never from anything else in the body.
   */
  @IsOptional()
  @IsIn(STAFF_ORDER_SOURCES)
  orderSource?: StaffOrderSource;

  /** AG-02: the app, required with `orderSource: 'aggregator'`. */
  @IsOptional()
  @IsIn(AGGREGATOR_CHANNELS)
  channel?: AggregatorChannel;
}

/**
 * ORD-3: one payment of an instant sale (`settle.payments[]`). The amount is
 * checked against the server's total, never trusted as the bill.
 */
export class InstantSaleTenderDto {
  @IsIn(ORDER_PAYMENT_METHODS)
  method: OrderPaymentMethod;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999.99)
  amount: number;

  /** Cash handed over; the change is `cashReceived - amount - tipAmount`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999.99)
  cashReceived?: number;

  /** QA P0-5: beside the bill, never in `amount`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999.99)
  tipAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transactionReference?: string;

  /** OFF-06, offline sync only: a card's last 4 digits (never more card data). */
  @IsOptional()
  @IsString()
  @Matches(CARD_LAST4_PATTERN)
  cardLast4?: string;

  /** OFF-06, offline sync only: the approval code on the terminal slip. */
  @IsOptional()
  @IsString()
  @Matches(CARD_APPROVAL_CODE_PATTERN)
  approvalCode?: string;

  /** OFF-06, offline sync only: a UPI payment's 12-digit UTR or its last 4. */
  @IsOptional()
  @IsString()
  @Matches(UPI_REFERENCE_PATTERN)
  upiReference?: string;

  /**
   * ORD-5: with method `return_credit`, the credit to spend (the exchange
   * return's id). Online only; at most the credit's balance.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  returnCreditId?: string;

  /**
   * RX-48: with method `gift_voucher`, the voucher's code as printed. Never
   * stored; online only; at most the voucher's balance. `store_credit`
   * spends the bill's customer's wallet and takes no reference.
   */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  voucherCode?: string;
}

/**
 * ORD-3: settle the order as it is created (an instant sale; `counter`
 * orders only). The payments must add up to the server's total exactly.
 */
export class InstantSaleSettleDto {
  @IsArray()
  @ArrayMaxSize(INSTANT_SALE_MAX_TENDERS)
  @ValidateNested({ each: true })
  @Type(() => InstantSaleTenderDto)
  payments: InstantSaleTenderDto[];

  /**
   * QA P0-3: MANAGER+ only. With no drawer open, the cash goes in as late
   * cash in the most recent session instead of a 409 `CASH_DRAWER_CLOSED`.
   */
  @IsOptional()
  @IsBoolean()
  lateCash?: boolean;
}

export class CreateOrderDto {
  @IsIn(ORDER_TYPES)
  orderType: OrderType;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  tableId?: string;

  /**
   * QA P1-6: the dine-in table is reserved for a booking due now (within
   * the hour, or late). The first request without this is refused with 409
   * `TABLE_RESERVED_NOW` (details: the booking's name, time and party
   * size); staff then choose: `seat_booking` seats that booking with this
   * order, `walk_in` seats a walk-in and leaves the booking waiting. A
   * booking later today never asks: the walk-in sits and the table goes
   * back to `reserved` when they leave.
   */
  @IsOptional()
  @IsIn(TABLE_SEAT_CHOICES)
  tableChoice?: TableSeatChoice;

  @IsOptional()
  @IsString()
  tableNumber?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OrderCustomerInfoDto)
  customerInfo?: OrderCustomerInfoDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  /**
   * IGNORED. Kept so existing clients still validate: the tax rate comes from
   * the business's settings (or its tax regime), never from the request.
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  taxRate?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;

  /**
   * RX-20: the sale's salesperson, a team member's **user id** (an active
   * member of this business, else 400 `SALESPERSON_INVALID`; a sale synced
   * from offline keeps going without one). Stored as
   * `orders.sales_staff_id`; their commission is earned on the lines they
   * sold (`staff_commissions`, on the net taxable value).
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  salesStaffId?: string;

  /** IGNORED. Service charge comes from business settings (`serviceCharge`). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  serviceCharge?: number;

  @IsOptional()
  @IsIn(ORDER_PRIORITIES)
  priority?: OrderPriority;

  /**
   * Target prep time in minutes; sets `estimatedCompletionTime`. When absent
   * (or 0) the server defaults it from the lines' menu `preparationTime`
   * (the longest), else 15 minutes (BE-DR-05).
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1440)
  estimatedMinutes?: number;

  /**
   * Delivery orders: the customer's map pin. With delivery zones set up it is
   * required, must fall in a zone, and the zone's fee is charged (BE-24).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  deliveryLocation?: DeliveryLocationDto;

  /**
   * BE-DLV-07: a manager's delivery fee (MANAGER+, else 403
   * DELIVERY_FEE_OVERRIDE_FORBIDDEN). Replaces the zone/band fee and lets an
   * out-of-area, unpinned or below-minimum delivery through; audited.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryFeeOverrideDto)
  deliveryFeeOverride?: DeliveryFeeOverrideDto;

  /**
   * A manager's approval for a discount above the STAFF cap
   * (`POST /business/:businessId/manager-approvals`). Single use, two minutes,
   * valid for this exact discount and this cashier (BE-POS-03).
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;

  /**
   * Client-minted key (a UUID) for this one order, resent unchanged on every
   * retry, including from the offline queue. A retry returns the order the
   * first request created (`idempotentReplay: true`) instead of a duplicate;
   * the same key with a different body is a 409 `IDEMPOTENCY_KEY_REUSED`.
   */
  @IsOptional()
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey?: string;

  /**
   * ORD-3: an instant sale. The order is created, its payments recorded (cash
   * into the open drawer), invoiced and completed in one transaction. Only
   * for `direct`-flow types (`counter`); the payments must cover the server's
   * total exactly (409 `INSTANT_SALE_TOTAL_MISMATCH` with the right figure).
   * A retry with the same `idempotencyKey` returns the same order, never a
   * second payment.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InstantSaleSettleDto)
  settle?: InstantSaleSettleDto;

  /**
   * Pay part of the bill with points (customers-brief §5.3, BE-CUS-01). The
   * server prices it (points × the programme rate), caps it, and spends the
   * points inside the order transaction. Needs `customerId` and the
   * `loyalty` feature.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => LoyaltyRedemptionInputDto)
  loyaltyRedemption?: LoyaltyRedemptionInputDto;

  /**
   * A coupon code (BE-CUS-27), validated and priced by the server and
   * redeemed inside the order transaction. Can't be combined with
   * `discount` (409 `COUPON_DISCOUNT_LOCKED`). Needs the `coupons` feature.
   */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  couponCode?: string;

  /**
   * AG-02: `aggregator` for an order a delivery app (Swiggy, Zomato) took,
   * keyed in at the till; absent or `pos` for a till order. The server
   * derives the tax treatment from it (section 9(5): no GST charged by the
   * restaurant), never from anything else in the body.
   */
  @IsOptional()
  @IsIn(STAFF_ORDER_SOURCES)
  orderSource?: StaffOrderSource;

  /** AG-02: the app, required with `orderSource: 'aggregator'`. */
  @IsOptional()
  @IsIn(AGGREGATOR_CHANNELS)
  channel?: AggregatorChannel;

  /**
   * AG-02: the app's own order id ("#4521" is stored as `4521`), required
   * with `orderSource: 'aggregator'`. Unique per business and channel: a
   * second order with it is a 409 `AGGREGATOR_ORDER_DUPLICATE`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(EXTERNAL_ORDER_ID_MAX_LENGTH + 8)
  externalOrderId?: string;
}

export class UpdateOrderItemsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
}

export class UpdateOrderItemStatusDto {
  @IsString()
  itemId: string;

  @IsIn(ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
}

/** PATCH …/items/:itemId/status. Cancelling goes through …/cancel. */
export class SetItemStatusDto {
  @IsIn(SETTABLE_ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served';
}

/** PATCH …/items/bulk-status */
export class BulkSetItemStatusDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  itemIds: string[];

  @IsIn(SETTABLE_ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served';
}

export class UpdateOrderStatusDto {
  @IsIn(SETTABLE_ORDER_STATUSES)
  status:
    | 'active'
    | 'preparing'
    | 'ready'
    | 'serving'
    | 'completed'
    | 'cancelled'
    | 'refunded';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /**
   * QA P0-1: "kitchen done" and "closed" are different. `completed` closes
   * the order (and frees its table) when nothing is left to pay. With money
   * still due it closes only with `closeUnpaid: true` from a MANAGER or
   * above (403 `ORDER_CLOSE_UNPAID_REQUIRES_MANAGER` otherwise); without the
   * flag it means "the food is out" (an older KDS sends `completed`): the
   * order moves to `serving` and stays open and payable, or, already
   * `serving`, is refused with 409 `ORDER_UNPAID`.
   */
  @IsOptional()
  @IsBoolean()
  closeUnpaid?: boolean;
  /**
   * QA P1-7: below MANAGER, a manager's approval for this action on this
   * order (`POST /business/:businessId/manager-approvals` with
   * `action: 'cancel_order'` and the `orderId`). Single use, two minutes. Without it
   * the request is refused with 403 `MANAGER_APPROVAL_REQUIRED`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;
}

export class ApplyDiscountDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsIn(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  /**
   * A manager's approval for a discount above the STAFF cap
   * (`POST /business/:businessId/manager-approvals`). Single use, two minutes,
   * valid for this exact discount and this cashier (BE-POS-03).
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;
}

export class AddItemsToOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  /**
   * Client-minted key (a UUID) for this one round, resent unchanged on every
   * retry. A retry returns the order as it is, with the round added once
   * (`idempotentReplay: true`); the same key with different lines or on
   * another order is a 409 `IDEMPOTENCY_KEY_REUSED`. Optional so clients
   * built before it keep working (a round without a key is not protected
   * against a lost response); every current client sends one.
   */
  @IsOptional()
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey?: string;
}

export class RemoveItemFromOrderDto {
  @IsString()
  itemId: string;
}

export class UpdateItemQuantityDto {
  @IsString()
  itemId: string;

  @IsInt()
  @Min(1)
  @Max(999)
  quantity: number;

  /** POS: raise the quantity although stock says the dish is out (confirmed). */
  @IsOptional()
  @IsBoolean()
  stockOverride?: boolean;
  /**
   * QA P1-7: below MANAGER, a manager's approval for this action on this
   * order (`POST /business/:businessId/manager-approvals` with
   * `action: 'void_after_kot'` and the `orderId`). Single use, two minutes. Without it
   * the request is refused with 403 `MANAGER_APPROVAL_REQUIRED`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;
}

export class CancelItemDto {
  @IsIn(ORDER_ITEM_CANCEL_REASONS)
  reason:
    | 'customer_changed_mind'
    | 'out_of_stock'
    | 'wrong_item'
    | 'kitchen_error'
    | 'other';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  /**
   * CQ-8: cancel only this many of the line (1 to its quantity − 1; the
   * whole quantity is the same as leaving it out). The line keeps its id at
   * the rest and a new cancelled line (`splitFrom` = this line) carries
   * these units. A manager's approval must name the same quantity.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  quantity?: number;

  /**
   * CQ-8: the id the cancelled part takes (a UUID the client mints once per
   * cancel). Sent again, the cancel is answered with the order as it is and
   * nothing more is cancelled. Required on a partial void synced from a
   * device; optional online (the server mints one).
   */
  @IsOptional()
  @IsUUID()
  cancelledLineId?: string;

  /**
   * QA P1-7: below MANAGER, a manager's approval for this action on this
   * order (`POST /business/:businessId/manager-approvals` with
   * `action: 'void_after_kot'` and the `orderId`). Single use, two minutes. Without it
   * the request is refused with 403 `MANAGER_APPROVAL_REQUIRED`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  managerApprovalToken?: string;
}

export class TransferOrderDto {
  @IsString()
  targetTableId: string;
}

export class MergeOrderDto {
  @IsString()
  sourceOrderId: string;
}

export class SplitOrderDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  itemIds: string[];

  @IsString()
  targetTableId: string;
}

/** `POST …/orders/:orderId/accept` (body optional). */
export class AcceptOrderDto {
  /**
   * QA P2-12: "ready in N minutes" (1–240). Sets the order's
   * `estimatedCompletionTime`; the guest tracker shows "Ready by 8:40 pm".
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(240)
  estimatedMinutes?: number;
}

/** `POST …/orders/:orderId/reject`. */
export class RejectOrderDto {
  /**
   * Free text for the customer and the audit. `spam` (BE-OO-29) also blocks
   * the order's device and phone from QR ordering here for 30 days, and the
   * third spam reject on one table within an hour pauses QR ordering on it.
   */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** BE-ORD-08: bring a just-completed order back to `ready`. */
export class RecallOrderDto {
  /** `kds` when sent from the kitchen display (lets STAFF recall there). */
  @IsOptional()
  @IsIn(['kds', 'orders'])
  source?: 'kds' | 'orders';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** ORD-4: `GET …/orders/by-invoice?number=INV2627/000123` (exact, trimmed). */
export class OrderByInvoiceQueryDto {
  @IsString()
  @Length(1, 64)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  number: string;
}

/**
 * Filters shared by `GET …/orders` and `GET …/orders/summary`. Dates are ISO
 * 8601 instants: the caller converts its business-timezone day boundaries
 * (e.g. `2026-10-01T00:00:00+05:30`) before sending them.
 */
export class OrderFiltersQueryDto {
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: (typeof ORDER_STATUSES)[number];

  /** BE-47: `pending`, `partial`, `paid`, `partially_refunded`, `refunded`. */
  @IsOptional()
  @IsIn(ORDER_PAYMENT_STATUSES)
  paymentStatus?: (typeof ORDER_PAYMENT_STATUSES)[number];

  @IsOptional()
  @IsIn(ORDER_TYPES)
  orderType?: OrderType;

  /** Created at or after this instant (inclusive). */
  @IsOptional()
  @IsISO8601()
  fromDate?: string;

  /** Created at or before this instant (inclusive). */
  @IsOptional()
  @IsISO8601()
  toDate?: string;

  /**
   * BE-ORD-02: completed (`actualCompletionTime`) at or after this instant
   * (inclusive). Only completed orders have a completion time, so either
   * completion bound limits the result to completed orders.
   */
  @IsOptional()
  @IsISO8601()
  completedFrom?: string;

  /** BE-ORD-02: completed strictly before this instant (exclusive end). */
  @IsOptional()
  @IsISO8601()
  completedTo?: string;

  /**
   * RX-20: sold by this team member (a user id): the order's salesperson
   * (`salesStaffId`) or a line's own (`items[].soldBy`).
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  salesStaffId?: string;
}

/** `GET …/orders`: the filters plus paging. */
export class ListOrdersQueryDto extends OrderFiltersQueryDto {
  /** Default 20; values above 100 are clamped to 100. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** `GET …/orders/active`. */
export class ActiveOrdersQueryDto {
  /**
   * KDS station view: only this station's not-yet-ready items, plus
   * `_stationMeta`. Implies `excludePendingApproval`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  stationId?: string;

  /**
   * `true` for kitchen screens (BE-ORD-05): leave out `pending_approval`
   * orders, which the kitchen must not start before a manager accepts them.
   * Default `false`, so POS open orders and the overview's approval prompt
   * still see them. Kitchen screens also never get ready-to-serve lines
   * (bottled water): they are dropped from each order, and an order with
   * nothing else is left out.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  )
  @IsBoolean()
  excludePendingApproval?: boolean;
}

/** UI-4d `GET …/orders/activity`: inclusive business days, at most a year. */
export class OrderActivityQueryDto {
  /** `YYYY-MM-DD`, business timezone. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  /** `YYYY-MM-DD`, business timezone; on or after `from`. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to: string;
}

/** `GET …/orders/stats`. */
export class OrderStatsQueryDto {
  /** A `YYYY-MM-DD` business day (business timezone); wins over `period`. */
  @IsOptional()
  @IsISO8601()
  date?: string;

  @IsOptional()
  @IsIn(['today', 'yesterday', 'week', 'month', 'quarter', 'year'])
  period?: 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year';
}

/**
 * `PATCH …/orders/:orderId/loyalty-redemption` (BE-CUS-01/02): set the points
 * paid on an unpaid order, or 0 to remove them. Replacing a redemption gives
 * the old points back and spends the new ones in one transaction.
 */
export class SetLoyaltyRedemptionDto {
  @IsInt()
  @Min(0)
  @Max(10000000)
  points: number;

  /** The `updatedAt` the till last saw; a stale one is 409 ORDER_CHANGED. */
  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}

/**
 * `PUT …/orders/:orderId/customer` (CQ-26): put a customer of this business
 * on an unpaid bill (an online order paid at the till), so it earns points
 * when it is settled. The same customer again is a no-op.
 */
export class AttachOrderCustomerDto {
  @IsUUID()
  customerId: string;
}

/**
 * `PATCH …/orders/:orderId/coupon` (BE-CUS-27): apply a coupon to an unpaid
 * order, or `code: null` to remove it (the use is given back).
 */
export class SetOrderCouponDto {
  @ValidateIf((o: SetOrderCouponDto) => o.code !== null)
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code: string | null;

  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}
