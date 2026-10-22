import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { DELIVERY_LIMITS } from '@ocopus/domain';

/** BE-DLV-03: give an assigned or picked-up delivery to another driver. */
export class ReassignDeliveryDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsOptional()
  @IsString()
  @MaxLength(DELIVERY_LIMITS.reasonMax)
  reason?: string;
}
