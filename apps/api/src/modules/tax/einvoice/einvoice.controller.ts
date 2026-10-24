import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { EinvoiceService } from './einvoice.service';
import { EinvoiceDeadlineService } from './einvoice-deadline.service';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  EinvoiceDeadlineResponseDto,
  RecordIrnDto,
  RecordIrnResponseDto,
} from '../dto/einvoice-deadline.dto';

/** TAX-3: who reads the deadline list and records an IRN (GST page roles). */
const EINVOICE_DEADLINE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

@Controller('business/:businessId/tax/einvoice')
@UsePipes(new ValidationPipe({ transform: true }))
export class EinvoiceController {
  constructor(
    private readonly einvoiceService: EinvoiceService,
    private readonly deadlineService: EinvoiceDeadlineService,
  ) {}

  /**
   * TAX-3: B2B invoices with no IRN yet, near or past the e-invoice
   * portal's 30-day reporting limit (Finance › GST badge). Empty unless
   * e-invoicing is on and the AATO band is ₹10 crore or more.
   */
  @Get('deadlines')
  @BusinessRoles(...EINVOICE_DEADLINE_ROLES)
  @ApiOkResponse({ type: EinvoiceDeadlineResponseDto })
  async getDeadlines(
    @Param('businessId') businessId: string,
  ): Promise<EinvoiceDeadlineResponseDto> {
    return { deadlines: await this.deadlineService.summary(businessId) };
  }

  /**
   * TAX-3: record the IRN the e-invoice portal issued for a pending B2B
   * invoice (`registered`), which clears its alert. 409
   * `EINVOICE_NOT_B2B_INVOICE` for any other order.
   */
  @Post('irn/:orderId')
  @BusinessRoles(...EINVOICE_DEADLINE_ROLES)
  @ApiOkResponse({ type: RecordIrnResponseDto })
  async recordIrn(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: RecordIrnDto,
    @Session() session: UserSession,
  ): Promise<RecordIrnResponseDto> {
    return {
      einvoice: await this.deadlineService.recordIrn(
        businessId,
        orderId,
        dto,
        session.user.id,
      ),
    };
  }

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
