import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsIn,
  MaxLength,
} from 'class-validator';
import { DELIVERY_LIMITS, VEHICLE_TYPES } from '@ocopus/domain';

/** BE-DLV-11: phone stored as E.164 (default region IN); vehicle from the list. */
export class CreateDriverDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(DELIVERY_LIMITS.nameMax)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  phone: string;

  @IsOptional()
  @IsIn(VEHICLE_TYPES)
  vehicleType?: string;
}
