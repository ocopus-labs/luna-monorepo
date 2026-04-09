import {
  IsNumber,
  IsString,
  IsNotEmpty,
  IsEmail,
  IsOptional,
  Min,
} from 'class-validator';

export class CreateStripeIntentDto {
  @IsNumber()
  @Min(1)
  amount: number;

  @IsString()
  @IsNotEmpty()
  currency: string;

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
}
