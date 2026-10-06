import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  IsEnum,
  IsInt,
  ValidateNested,
  Min,
  Max,
  MaxLength,
  ArrayMinSize,
  ArrayMaxSize,
  Length,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { OrderType, OrderPriority } from '../interfaces';
import {
  ORDER_DISCOUNT_TYPES,
  ORDER_ITEM_CANCEL_REASONS,
  ORDER_ITEM_STATUSES,
  ORDER_PRIORITIES,
  ORDER_TYPES,
  SETTABLE_ORDER_ITEM_STATUSES,
  SETTABLE_ORDER_STATUSES,
} from '@ocopus/domain';
import { DeliveryLocationDto } from 'src/modules/delivery/dto/delivery-location.dto';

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
}

export class DiscountDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsEnum(ORDER_DISCOUNT_TYPES)
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

/**
 * POST /orders/quote — price a cart without creating anything. Same item and
 * discount shapes as CreateOrderDto; tax and service charge come from the
 * business, exactly as on create.
 */
export class QuoteOrderDto {
  @IsOptional()
  @IsEnum(ORDER_TYPES)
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
   * Delivery orders: the customer's map pin. With delivery zones set up it is
   * required, must fall in a zone, and the zone's fee is added (BE-24).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  deliveryLocation?: DeliveryLocationDto;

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

export class CreateOrderDto {
  @IsEnum(ORDER_TYPES)
  orderType: OrderType;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  tableId?: string;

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

  /** IGNORED. Service charge comes from business settings (`serviceCharge`). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  serviceCharge?: number;

  @IsOptional()
  @IsEnum(ORDER_PRIORITIES)
  priority?: OrderPriority;

  @IsOptional()
  @IsNumber()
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

  @IsEnum(ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
}

/** PATCH …/items/:itemId/status. Cancelling goes through …/cancel. */
export class SetItemStatusDto {
  @IsEnum(SETTABLE_ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served';
}

/** PATCH …/items/bulk-status */
export class BulkSetItemStatusDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  itemIds: string[];

  @IsEnum(SETTABLE_ORDER_ITEM_STATUSES)
  status: 'pending' | 'preparing' | 'ready' | 'served';
}

export class UpdateOrderStatusDto {
  @IsEnum(SETTABLE_ORDER_STATUSES)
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
}

export class ApplyDiscountDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsEnum(ORDER_DISCOUNT_TYPES)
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
}

export class CancelItemDto {
  @IsEnum(ORDER_ITEM_CANCEL_REASONS)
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
