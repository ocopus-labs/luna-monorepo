import {
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsArray,
  IsBoolean,
  ValidateNested,
  Min,
  Max,
  MaxLength,
  Matches,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  IsIn,
  IsObject,
  Length,
} from 'class-validator';
import {
  GUEST_LANGUAGES,
  ONLINE_PAYMENT_METHODS,
  type GuestLanguage,
  type OnlinePaymentMethod,
} from '@ocopus/domain';
import { Type } from 'class-transformer';
// See address.dto.ts: imported from the file rather than the `src/lib/common`
// barrel, which pulls in an ESM-only package that Jest cannot parse.
import { IsPhoneNumber } from 'src/lib/common/decorators/is-phone-number.decorator';
import { DeliveryLocationDto } from 'src/modules/delivery/dto/delivery-location.dto';

export class CustomerOrderItemModifierDto {
  @IsString()
  id: string;

  @IsString()
  @MaxLength(100)
  name: string;

  @IsNumber()
  @Min(0)
  @Max(100000)
  price: number;
}

export class CustomerOrderItemModifiersDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerOrderItemModifierDto)
  size?: CustomerOrderItemModifierDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerOrderItemModifierDto)
  spiceLevel?: CustomerOrderItemModifierDto;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(10)
  preparation?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CustomerOrderItemModifierDto)
  @ArrayMaxSize(20)
  addOns?: CustomerOrderItemModifierDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(10)
  removals?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialInstructions?: string;
}

export class CustomerOrderItemDto {
  @IsString()
  menuItemId: string;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsInt()
  @Min(1)
  @Max(50)
  quantity: number;

  @IsNumber()
  @Min(0)
  @Max(100000)
  basePrice: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerOrderItemModifiersDto)
  modifiers?: CustomerOrderItemModifiersDto;
}

export class CustomerPlaceOrderDto {
  @IsString()
  @MaxLength(20)
  tableNumber: string;

  /**
   * The `t` query param of the table's QR URL (BE-TBL-05). Required once the
   * table has a tokenised code: a missing or rotated token is 403
   * `TABLE_QR_INVALID`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tableToken?: string;

  @IsString()
  @MaxLength(255)
  customerName: string;

  @IsString()
  @MaxLength(20)
  @IsPhoneNumber()
  customerPhone: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CustomerOrderItemDto)
  items: CustomerOrderItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialInstructions?: string;

  /**
   * Client-minted key (a UUID) for this checkout, resent unchanged on every
   * retry. A retry returns the order the first request created
   * (`idempotentReplay: true`) instead of placing a second one; the same key
   * with a different body is a 409 `IDEMPOTENCY_KEY_REUSED`.
   */
  @IsOptional()
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey?: string;

  /**
   * BE-OO-26: the table session's 4-digit PIN (ask staff), when the business
   * has `qrTablePin` on. Needed once per device per table session: 400
   * `TABLE_PIN_REQUIRED` without it, 400 `TABLE_PIN_INVALID` when wrong, 429
   * `TABLE_PIN_LOCKED` after 5 wrong tries in 10 minutes.
   */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/, { message: 'tablePin must be 4 digits' })
  tablePin?: string;

  /**
   * BE-OO-28: the device's location, only if the diner allowed it. A hint
   * for staff (`farFromStore`), never a reason to refuse the order.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  location?: DeliveryLocationDto;
  /**
   * i18n PR 4: the language the guest checked out in (`en` / `hi` / `mr`),
   * kept on the order (`customerInfo.locale`) so later messages can use it.
   * Not part of the idempotency fingerprint.
   */
  @IsOptional()
  @IsIn(GUEST_LANGUAGES)
  locale?: GuestLanguage;
}

export class CustomerPaymentDto {
  @IsNumber()
  @Min(0.01)
  @Max(500000)
  amount: number;

  @IsString()
  @MaxLength(50)
  method: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transactionReference?: string;
}

/**
 * `PUT …/ordering/settings`. `qrPrepayAbove` and `requirePrepayment` were
 * removed (BE-QR-02); a stale client that still sends them has them stripped
 * by the global whitelist pipe, not refused.
 */
export class UpdateOrderingSettingsDto {
  @IsOptional()
  @IsBoolean()
  selfOrderEnabled?: boolean;

  /** BE-OO-25: QR place only while the table is seated. Default false. */
  @IsOptional()
  @IsBoolean()
  qrRequireSeated?: boolean;

  /** BE-OO-26: QR place needs the table session PIN. Default false. */
  @IsOptional()
  @IsBoolean()
  qrTablePin?: boolean;

  /**
   * QA P2-10: later QR rounds from a table staff already accepted skip the
   * approval queue. Default true.
   */
  @IsOptional()
  @IsBoolean()
  qrSkipApprovalAfterAccept?: boolean;

  /** Guests can call staff from the table QR (restroiq-gaps-brief §2). Default true. */
  @IsOptional()
  @IsBoolean()
  serviceRequestsEnabled?: boolean;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class GenerateCustomerPaymentQrDto {
  /**
   * Only without `trackingToken`: with one, the amount is the order's balance
   * due and this is ignored (CUS-29).
   */
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(500000)
  amount?: number;

  /** The placed order to collect for; its balance due is the QR amount. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  trackingToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class CreatePaymentCheckoutDto {
  @IsString()
  @MaxLength(2048)
  returnUrl: string;
}

// ==================== Online Ordering DTOs ====================

export class OnlineOrderItemDto {
  @IsString()
  menuItemId: string;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsInt()
  @Min(1)
  @Max(50)
  quantity: number;

  @IsNumber()
  @Min(0)
  @Max(100000)
  basePrice: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerOrderItemModifiersDto)
  modifiers?: CustomerOrderItemModifiersDto;
}

export class OnlineOrderCheckoutDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OnlineOrderItemDto)
  items: OnlineOrderItemDto[];

  @IsString()
  @Matches(/^(takeaway|delivery)$/, {
    message: 'orderType must be either takeaway or delivery',
  })
  orderType: 'takeaway' | 'delivery';

  @IsString()
  @MaxLength(255)
  customerName: string;

  @IsString()
  @MaxLength(20)
  @IsPhoneNumber()
  customerPhone: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  customerEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  deliveryAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryNotes?: string;

  /**
   * Delivery orders: the customer's map pin. With delivery zones set up it is
   * required, must fall in a zone, and the zone's fee is charged (BE-24).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  deliveryLocation?: DeliveryLocationDto;

  @IsString()
  @MaxLength(50)
  paymentMethod: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  couponCode?: string;

  /**
   * Client-minted key (a UUID) for this checkout, resent unchanged on every
   * retry. A retry returns the order the first request created
   * (`idempotentReplay: true`) instead of placing a second one; the same key
   * with a different body is a 409 `IDEMPOTENCY_KEY_REUSED`.
   */
  @IsOptional()
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey?: string;

  /**
   * i18n PR 4: the language the guest checked out in (`en` / `hi` / `mr`),
   * kept on the order (`customerInfo.locale`) so later messages can use it.
   * Not part of the idempotency fingerprint.
   */
  @IsOptional()
  @IsIn(GUEST_LANGUAGES)
  locale?: GuestLanguage;
}

/**
 * The storefront cart to price (BE-02). Same line contract as checkout; no
 * contact details, no idempotency key, nothing written.
 */
export class OnlineQuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OnlineOrderItemDto)
  items: OnlineOrderItemDto[];

  @IsString()
  @Matches(/^(takeaway|delivery)$/, {
    message: 'orderType must be either takeaway or delivery',
  })
  orderType: 'takeaway' | 'delivery';

  /** Delivery: the map pin the zone and fee are resolved from (BE-24). */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryLocationDto)
  deliveryLocation?: DeliveryLocationDto;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  couponCode?: string;
}

/** A QR table cart to price (BE-02). */
export class CustomerQuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CustomerOrderItemDto)
  items: CustomerOrderItemDto[];
}

/** Tracker feedback (CUS-28): an integer rating and an optional comment. */
export class OrderFeedbackDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class PreviewCouponDto {
  @IsString()
  @MaxLength(40)
  code: string;

  @IsNumber()
  @Min(0)
  @Max(1000000)
  subtotal: number;

  @IsString()
  @Matches(/^(takeaway|delivery)$/, {
    message: 'orderType must be either takeaway or delivery',
  })
  orderType: 'takeaway' | 'delivery';
}

/** CX5: where "pay on delivery / pickup" is offered. */
export class OnlineDeliveryCodForDto {
  @IsOptional()
  @IsBoolean()
  delivery?: boolean;

  @IsOptional()
  @IsBoolean()
  takeaway?: boolean;
}

/**
 * CX5 (plan §6.3, §4.12): Settings › Online store › Delivery. Every key is
 * optional (a partial save keeps the others); `null` clears a threshold.
 */
export class OnlineDeliverySettingsDto {
  /** Free delivery when the items after coupon reach this; null = never. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000)
  freeAbove?: number | null;

  /** Cash on delivery only up to this total; null = no cap (default ₹2,000). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000)
  codCap?: number | null;

  @IsOptional()
  @IsBoolean()
  codNeedsVerifiedPhone?: boolean;

  @IsOptional()
  @IsBoolean()
  firstOrderPrepaid?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => OnlineDeliveryCodForDto)
  codFor?: OnlineDeliveryCodForDto;

  /**
   * Delivery hours in the business-hours shape (`{ Monday: { open, close,
   * isClosed? }, … }`, outlet timezone); null = the business hours.
   */
  @IsOptional()
  @IsObject()
  windows?: Record<string, unknown> | null;

  @IsOptional()
  @IsBoolean()
  riderSms?: boolean;

  @IsOptional()
  @IsBoolean()
  liveLocation?: boolean;
}

export class UpdateOnlineOrderingSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  acceptsDelivery?: boolean;

  @IsOptional()
  @IsBoolean()
  acceptsTakeaway?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100000)
  minOrderAmount?: number;

  /** From `ONLINE_PAYMENT_METHODS` (`cash`, `online`, `card`). `online` needs a ready gateway. */
  @IsOptional()
  @IsArray()
  @IsIn(ONLINE_PAYMENT_METHODS, { each: true })
  @ArrayUnique()
  @ArrayMaxSize(10)
  acceptedPaymentMethods?: OnlinePaymentMethod[];

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(300)
  estimatedPrepTime?: number;

  @IsOptional()
  @IsBoolean()
  authEnabled?: boolean;

  /** Not available at launch (SMS deferred): `true` is 400 ONLINE_ORDERING_INVALID. */
  @IsOptional()
  @IsBoolean()
  requirePhoneVerification?: boolean;

  /** CX5: the delivery rules (partial; merged over what is stored). */
  @IsOptional()
  @ValidateNested()
  @Type(() => OnlineDeliverySettingsDto)
  delivery?: OnlineDeliverySettingsDto;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
