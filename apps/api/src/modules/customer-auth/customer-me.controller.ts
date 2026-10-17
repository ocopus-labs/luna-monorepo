import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '../../lib/common/decorators';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { EndCustomer } from '../../lib/common/decorators/end-customer.decorator';
import { CustomerMeService } from './customer-me.service';
import { EndCustomerDataExportService } from './end-customer-data-export.service';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';
import { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';

@UseInterceptors(GuestContactInterceptor)
@Controller('customer-auth/me')
// End customers never hold a staff session, so the global staff AuthGuard must
// stand aside here or it 401s every request before CustomerAuthGuard runs.
// This is not "public": CustomerAuthGuard below rejects anyone without a
// customer session.
@AllowAnonymous()
@UseGuards(CustomerAuthGuard)
export class CustomerMeController {
  constructor(
    private readonly service: CustomerMeService,
    private readonly exportService: EndCustomerDataExportService,
    private readonly anonymization: EndCustomerAnonymizationService,
  ) {}

  @Get()
  async profile(@EndCustomer() ec: { id: string }) {
    return this.service.getProfile(ec.id);
  }

  @Get('loyalty')
  async loyalty(@EndCustomer() ec: { id: string }) {
    return { loyalty: await this.service.getLoyalty(ec.id) };
  }

  @Get('orders')
  async orders(
    @EndCustomer() ec: { id: string },
    @Query('slug') slug?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitStr?: string,
  ) {
    const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
    return this.service.getOrders(ec.id, { slug, cursor, limit });
  }

  @Get('sessions')
  async sessions(
    @EndCustomer() ec: { id: string },
    @Req() req: Record<string, unknown>,
  ) {
    const session = req.endCustomerSession as { id?: string } | undefined;
    const currentSessionId = session?.id;
    return {
      sessions: await this.service.listSessions(ec.id, currentSessionId),
    };
  }

  @Post('sessions/:id/revoke')
  @HttpCode(200)
  @Throttle({ short: { ttl: 2000, limit: 3 } })
  async revokeSession(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
  ) {
    return this.service.revokeSession(ec.id, id);
  }

  /** GDPR Article 20 — export all data held about this account as JSON. */
  @Post('export')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60000, limit: 3 } })
  async exportData(@EndCustomer() ec: { id: string }) {
    return this.exportService.generateExport(ec.id);
  }

  /** GDPR Article 17 — request erasure (30-day grace, then anonymized). */
  @Delete()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ medium: { ttl: 60000, limit: 3 } })
  async requestDeletion(@EndCustomer() ec: { id: string }) {
    return this.anonymization.requestDeletion(ec.id);
  }

  /** Cancel a pending erasure request. */
  @Post('cancel-deletion')
  @HttpCode(HttpStatus.OK)
  async cancelDeletion(@EndCustomer() ec: { id: string }) {
    return this.anonymization.cancelDeletion(ec.id);
  }

  // ==================== Saved addresses ====================

  @Get('addresses')
  async listAddresses(@EndCustomer() ec: { id: string }) {
    return this.service.listAddresses(ec.id);
  }

  @Post('addresses')
  @Throttle({ medium: { ttl: 60000, limit: 20 } })
  async createAddress(
    @EndCustomer() ec: { id: string },
    @Body() dto: CreateAddressDto,
  ) {
    return this.service.createAddress(ec.id, dto);
  }

  @Patch('addresses/:id')
  @Throttle({ medium: { ttl: 60000, limit: 30 } })
  async updateAddress(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.service.updateAddress(ec.id, id, dto);
  }

  @Post('addresses/:id/default')
  @HttpCode(HttpStatus.OK)
  async setDefaultAddress(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
  ) {
    return this.service.setDefaultAddress(ec.id, id);
  }

  @Delete('addresses/:id')
  @HttpCode(HttpStatus.OK)
  async deleteAddress(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
  ) {
    return this.service.deleteAddress(ec.id, id);
  }

  // ==================== Reorder ====================

  /** Rehydrate a cart from a past order, reconciled against the current menu. */
  @Post('orders/:orderId/reorder')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 20 },
  })
  async reorder(
    @EndCustomer() ec: { id: string },
    @Param('orderId') orderId: string,
  ) {
    return this.service.reorder(ec.id, orderId);
  }
}
