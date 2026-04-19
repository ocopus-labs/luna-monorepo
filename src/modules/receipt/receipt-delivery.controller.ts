import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ReceiptDeliveryService } from './receipt-delivery.service';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { IsIn, IsNotEmpty, IsString } from 'class-validator';

export class SendReceiptDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['email', 'whatsapp'])
  channel: string;

  @IsString()
  @IsNotEmpty()
  recipient: string;
}

@Controller('business/:businessId/orders/:orderId')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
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
