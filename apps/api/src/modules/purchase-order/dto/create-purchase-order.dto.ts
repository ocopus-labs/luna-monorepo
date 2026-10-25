import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  MAX_PURCHASE_ORDER_LINES,
  PURCHASE_ORDER_NOTES_MAX,
} from '@ocopus/domain';

/** A calendar date in the business's time zone (`2026-10-16`). */
export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export class CreatePurchaseOrderItemDto {
  /**
   * A stock item of this business. Give this, or `catalogItemId` (+
   * `variantId`) for a catalog line (RX-03): exactly one of the two.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  inventoryItemId?: string;

  /**
   * RX-03: a catalog item (style). The line goes to the stock item its
   * variant (or, without variants, the item) is linked to; not linked to
   * exactly one = 422 `PO_VARIANT_NO_STOCK_LINK`.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  catalogItemId?: string;

  /** RX-03: the variant of `catalogItemId` (required when the item has variants). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  variantId?: string;

  /** RX-03: HSN, 4, 6 or 8 digits. Default: the catalog item's. */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  hsnCode?: string;

  /**
   * RX-03: GST rate in percent (one of `PURCHASE_GST_RATES`). Default: the
   * catalog item's rate under the rate rules on the order date (TAX-1), 0
   * for a stock-item line. Only on a business on GST.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  @Type(() => Number)
  gstRate?: number;

  /** In `unit` (the purchase unit): 4 (bags), 10 (kg). 3 dp. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  quantity: number;

  /**
   * A standard unit of the item's family (kg, g, L, pc, dozen…) or one of its
   * custom units ("Bag"). Default: the item's purchase unit, else its display
   * unit.
   */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  unit?: string;

  /**
   * Agreed price per `unit`. Default: the item's average cost per `unit`.
   * Totals are always the server's (quantity × price, half-up to the paisa).
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(10_000_000)
  @Type(() => Number)
  unitPrice?: number;
}

/** `POST …/purchase-orders` (INV-FR-22, -23). */
export class CreatePurchaseOrderDto {
  /** An active supplier of this business. Required to send. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  supplierId?: string;

  /** `sent` saves and sends in one call (Q23). Default `draft`. */
  @IsOptional()
  @IsIn(['draft', 'sent'])
  status?: 'draft' | 'sent';

  /** Business-tz date (`YYYY-MM-DD`); default today. An ISO instant is read in the business's zone. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  orderDate?: string;

  /** On or after `orderDate`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  expectedDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(PURCHASE_ORDER_NOTES_MAX)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseOrderItemDto)
  items: CreatePurchaseOrderItemDto[];

  /** A retry with the same key returns the first PO (INV-FR-23). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

/** `PATCH …/purchase-orders/:id`: drafts only; `items` replaces every line. */
export class UpdatePurchaseOrderDto {
  /** null clears it (a draft may have no supplier). */
  @IsOptional()
  @IsString()
  supplierId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  orderDate?: string;

  /** null clears it. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  expectedDate?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(PURCHASE_ORDER_NOTES_MAX)
  notes?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseOrderItemDto)
  items?: CreatePurchaseOrderItemDto[];
}

/** `PATCH …/purchase-orders/:id/reject` (RX-03, owners): why it goes back to draft. */
export class RejectPurchaseOrderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

/** `POST …/purchase-orders/:id/email` (RX-03): the PO PDF to the supplier. */
export class EmailPurchaseOrderDto {
  /** Default: the supplier's email on file. */
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  to?: string;

  /** A short note above the order in the email. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
}

/** `GET …/purchase-orders/catalog/items` (RX-03): products to order by variant. */
export class PoCatalogSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** `PATCH …/purchase-orders/:id/send`: optionally names the supplier first. */
export class SendPurchaseOrderDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  supplierId?: string;
}

/** `GET …/purchase-orders`. */
export class PurchaseOrderListQueryDto {
  @IsOptional()
  @IsIn([
    'draft',
    'pending_approval',
    'sent',
    'partially_received',
    'received',
    'cancelled',
    'open',
  ])
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierId?: string;

  @IsOptional()
  @IsIn(['manual', 'auto_reorder'])
  source?: string;

  /** PO number or supplier name (contains). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Only POs with a line for this inventory item. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  inventoryItemId?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}
