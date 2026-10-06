import { IsString, IsIn } from 'class-validator';
import { SETTABLE_DELIVERY_STATUSES } from '@ocopus/domain';

export class UpdateDeliveryStatusDto {
  @IsString()
  @IsIn(SETTABLE_DELIVERY_STATUSES)
  status: string;
}
