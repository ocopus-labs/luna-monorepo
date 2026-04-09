import { IsString, IsIn } from 'class-validator';

export class UpdateDeliveryStatusDto {
  @IsString()
  @IsIn(['assigned', 'picked_up', 'in_transit', 'delivered', 'failed'])
  status: string;
}
