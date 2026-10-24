import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Logger,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ReceiptDeliveryService } from './receipt-delivery.service';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SendReceiptDto } from './dto/send-receipt.dto';

@Controller('business/:businessId/orders/:orderId')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class ReceiptDeliveryController {
  private readonly logger = new Logger(ReceiptDeliveryController.name);

  constructor(
    private readonly receiptDeliveryService: ReceiptDeliveryService,
  ) {}

  @Post('send-receipt')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async sendReceipt(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: SendReceiptDto,
    @Session() session: UserSession,
  ) {
    const delivery = await this.receiptDeliveryService.sendReceipt(
      businessId,
      orderId,
      dto.channel,
      dto.recipient,
      session.user.id,
    );

    return {
      message: `Receipt ${delivery.status === 'sent' ? 'sent' : 'delivery failed'}`,
      delivery,
    };
  }

  @Get('receipt-deliveries')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getDeliveries(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Session() session: UserSession,
  ) {
    const deliveries = await this.receiptDeliveryService.getDeliveries(
      businessId,
      orderId,
    );

    return { deliveries };
  }
}
