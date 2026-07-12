import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  IsEnum,
  IsBoolean,
  ValidateNested,
  Min,
  IsObject,
  MaxLength,
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { OrderType, OrderPriority } from '../interfaces';

class CustomerAddressDto {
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

class CustomerInfoDto {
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
  @Type(() => CustomerAddressDto)
  address?: CustomerAddressDto;
}

class OrderItemModifierDto {
  @IsString()
  id: string;

  @IsString()
  name: string;

  @IsNumber()
  price: number;
}

class ItemModifiersDto {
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

class OrderItemDto {
  @IsString()
  menuItemId: string;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsNumber()
  @Min(1)
  quantity: number;

  @IsNumber()
  @Min(0)
  basePrice: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => ItemModifiersDto)
  modifiers?: ItemModifiersDto;
}

class DiscountDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsEnum(['percentage', 'fixed'])
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class CreateOrderDto {
  @IsEnum(['dine_in', 'takeaway', 'delivery', 'online'])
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
  @Type(() => CustomerInfoDto)
  customerInfo?: CustomerInfoDto;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  taxRate?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;

  @IsOptional()
  @IsNumber()
  @Min(0)
  serviceCharge?: number;

  @IsOptional()
  @IsEnum(['low', 'normal', 'high', 'urgent'])
  priority?: OrderPriority;

  @IsOptional()
  @IsNumber()
  estimatedMinutes?: number;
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

  @IsEnum(['pending', 'preparing', 'ready', 'served', 'cancelled'])
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
}

export class UpdateOrderStatusDto {
  @IsEnum([
    'active',
    'preparing',
    'ready',
    'serving',
    'completed',
    'cancelled',
    'refunded',
  ])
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

  @IsEnum(['percentage', 'fixed'])
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class AddItemsToOrderDto {
  @IsArray()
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

  @IsNumber()
  @Min(1)
  quantity: number;
}

export class CancelItemDto {
  @IsEnum([
    'customer_changed_mind',
    'out_of_stock',
    'wrong_item',
    'kitchen_error',
    'other',
  ])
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
