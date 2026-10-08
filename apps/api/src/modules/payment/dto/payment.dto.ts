import {
  IsString,
  IsOptional,
  IsNumber,
  IsEnum,
  IsArray,
  ValidateNested,
  Min,
  Max,
  MaxLength,
  IsISO8601,
  Length,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PAYMENT_METHODS, type PaymentMethod } from '../interfaces';
import {
  SETTABLE_PAYMENT_STATUSES,
  type SettablePaymentStatus,
} from '@ocopus/domain';

export class PaymentCustomerInfoDto {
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
}

export class BillingAddressDto {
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

  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;
}

export class CreatePaymentDto {
  @IsString()
  orderId: string;

  @IsNumber()
  @Min(0.01)
  @Max(999999.99)
  amount: number;

  @IsEnum(PAYMENT_METHODS)
  method: PaymentMethod;

  @IsString()
  idempotencyKey: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PaymentCustomerInfoDto)
  customerInfo?: PaymentCustomerInfoDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => BillingAddressDto)
  billingAddress?: BillingAddressDto;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transactionReference?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(999999.99)
  tipAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(999999.99)
  cashReceived?: number;
}

export class SplitPaymentItemDto {
  @IsNumber()
  @Min(0.01)
  @Max(999999.99)
  amount: number;

  @IsEnum(PAYMENT_METHODS)
  method: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transactionReference?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(999999.99)
  cashReceived?: number;
}

export class CreateSplitPaymentDto {
  @IsString()
  orderId: string;

  @IsString()
  idempotencyKey: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SplitPaymentItemDto)
  payments: SplitPaymentItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PaymentCustomerInfoDto)
  customerInfo?: PaymentCustomerInfoDto;
}

export class ProcessRefundDto {
  @IsNumber()
  @Min(0.01)
  @Max(999999.99)
  amount: number;

  /** Optional, at most 500 characters (BE-FIN-34). */
  @IsOptional()
  @IsString()
  @MaxLength(500) // REFUND_REASON_MAX_LENGTH (a literal so the OpenAPI plugin documents it)
  reason?: string;

  @IsEnum(PAYMENT_METHODS)
  refundMethod: PaymentMethod;

  /**
   * Client-minted key (a UUID) for this one refund, resent unchanged on every
   * retry. A retry returns the refund the first request recorded
   * (`idempotentReplay: true`) instead of refunding again; the same key with a
   * different payment, amount, method or reason is a 409
   * `IDEMPOTENCY_KEY_REUSED`.
   */
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey: string;
}

export class UpdatePaymentStatusDto {
  @IsEnum(SETTABLE_PAYMENT_STATUSES)
  status: SettablePaymentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transactionReference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  failureReason?: string;
}

/**
 * Staff action on a customer's self-reported payment. `expectedUpdatedAt` is
 * the payment's `updatedAt` as staff saw it — if the customer edited the
 * report since, the action is refused with 409 instead of applying blind.
 */
export class ConfirmSelfReportDto {
  @IsISO8601()
  expectedUpdatedAt: string;
}

export class RejectSelfReportDto extends ConfirmSelfReportDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
