import {
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

/** `POST public/business/:slug/delivery/check` (plan §12.2). */
export class DeliveryCheckDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  /** The cart's items subtotal, to say "Add ₹60 for delivery". */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000000)
  subtotal?: number;
}
