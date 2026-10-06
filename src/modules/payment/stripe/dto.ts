import {
  IsNumber,
  IsString,
  IsNotEmpty,
  IsEmail,
  IsOptional,
  Min,
} from 'class-validator';

export class CreateStripeIntentDto {
  /**
   * Amount to collect in MAJOR units (e.g. 100.50). Optional: defaults to the
   * order's balance due, and is never allowed above it.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  /** Ignored: the order's own currency is always used. Kept for old clients. */
  @IsOptional()
  @IsString()
  currency?: string;

  @IsString()
  @IsNotEmpty()
  orderId: string;

  @IsEmail()
  @IsOptional()
  customerEmail?: string;
}

export class ConfirmStripePaymentDto {
  @IsString()
  @IsNotEmpty()
  intentId: string;

  /** The order this POS payment is for; must match the intent's metadata. */
  @IsOptional()
  @IsString()
  orderId?: string;
}

/** Online checkout: the amount and currency always come from the order. */
export class OnlineStripeIntentDto {
  @IsString()
  @IsNotEmpty()
  orderId: string;

  /** Ignored (server total is charged). Kept so existing clients validate. */
  @IsOptional()
  @IsNumber()
  amount?: number;

  /** Ignored (order currency is used). */
  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsEmail()
  customerEmail?: string;
}
