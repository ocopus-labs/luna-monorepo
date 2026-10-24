import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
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

// BND-3b: guest checkout (commerce) uses it, so it lives in src/lib/orders.
export { DeliveryCheckDto } from 'src/lib/orders/delivery-check.dto';
