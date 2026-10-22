import {
  IsString,
  IsOptional,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';
import { DELIVERY_LIMITS, VEHICLE_TYPES } from '@ocopus/domain';

/**
 * BE-DLV-11: availability (`status`) is server-derived and no longer
 * settable (D3); a stored `status` in the body is ignored.
 */
export class UpdateDriverDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(DELIVERY_LIMITS.nameMax)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsIn(VEHICLE_TYPES)
  vehicleType?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
