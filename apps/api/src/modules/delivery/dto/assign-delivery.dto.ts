import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class AssignDeliveryDto {
  @IsString()
  @IsNotEmpty()
  orderId: string;

  @IsString()
  @IsNotEmpty()
  driverId: string;

  /**
   * QA-5: the guest chose to pay online and hasn't; a manager's explicit
   * choice to send it as cash on delivery instead (audited). Without it such
   * an order is refused (`DELIVERY_AWAITING_ONLINE_PAYMENT`).
   */
  @IsOptional()
  @IsBoolean()
  convertToCod?: boolean;
}

/** QA-5: send a failed delivery again with a driver. */
export class RetryDeliveryDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;
}
