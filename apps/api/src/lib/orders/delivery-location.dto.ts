import { IsLatitude, IsLongitude } from 'class-validator';

/** A map pin (decision 2026-10-06): WGS84 degrees. */
export class DeliveryLocationDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;
}
