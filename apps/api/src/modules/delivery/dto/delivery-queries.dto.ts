import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DRIVER_STATUSES } from '@ocopus/domain';

/** `GET …/delivery/drivers?status=` (BE-DLV-11). */
export class DriversQueryDto {
  @IsOptional()
  @IsIn(DRIVER_STATUSES)
  status?: string;
}

/** `GET delivery/fee` (BE-DLV-13): validated numbers, never `NaN`. */
export class DeliveryFeeQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  businessId: string;

  @Type(() => Number)
  @IsLatitude()
  lat: number;

  @Type(() => Number)
  @IsLongitude()
  lng: number;
}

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
