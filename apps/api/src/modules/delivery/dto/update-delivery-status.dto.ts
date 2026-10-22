import { IsString, IsIn, IsOptional, MaxLength } from 'class-validator';
import { DELIVERY_LIMITS, SETTABLE_DELIVERY_STATUSES } from '@ocopus/domain';

export class UpdateDeliveryStatusDto {
  @IsString()
  @IsIn(SETTABLE_DELIVERY_STATUSES)
  status: string;

  /** Optional with `failed` (D6): audited, never shown to the guest. */
  @IsOptional()
  @IsString()
  @MaxLength(DELIVERY_LIMITS.reasonMax)
  reason?: string;
}
