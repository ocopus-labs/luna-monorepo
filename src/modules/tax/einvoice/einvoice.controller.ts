import {
  Controller,
  Get,
  Post,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { EinvoiceService } from './einvoice.service';
import { BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/tax/einvoice')
@UsePipes(new ValidationPipe({ transform: true }))
export class EinvoiceController {
  constructor(private readonly einvoiceService: EinvoiceService) {}

  /**
   * Generate an IRN (Invoice Reference Number) for an order.
   * Requires MANAGER+ role.
   */
  @Post('generate/:orderId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateIrn(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    const result = await this.einvoiceService.generateIrn(businessId, orderId);
    return { einvoice: result };
  }

  /**
   * Generate an e-way bill for a delivery order above Rs 50,000.
   * Requires MANAGER+ role.
   */
  @Post('eway-bill/:orderId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateEwayBill(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    const result = await this.einvoiceService.generateEwayBill(
      businessId,
      orderId,
    );
    return { einvoice: result };
  }

  /**
   * Get the e-invoice / IRN status for an order.
   */
  @Get('status/:orderId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  async getStatus(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    const status = await this.einvoiceService.getEinvoiceStatus(
      businessId,
      orderId,
    );
    return { einvoice: status };
  }
}
