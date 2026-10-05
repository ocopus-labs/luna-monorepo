import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';

export class PosRazorpayCreateOrderDto {
  @IsUUID()
  orderId: string;

  /**
   * Amount to collect in MAJOR units (rupees). Optional: defaults to the
   * order's balance due. Never more than the balance due.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;
}

export class PosRazorpayVerifyDto {
  @IsUUID()
  orderId: string;

  @IsString()
  @IsNotEmpty()
  razorpay_order_id: string;

  @IsString()
  @IsNotEmpty()
  razorpay_payment_id: string;

  @IsString()
  @IsNotEmpty()
  razorpay_signature: string;
}
