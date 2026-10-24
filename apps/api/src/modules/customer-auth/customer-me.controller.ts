import { withLegacyBusinessId } from 'src/lib/common/utils/legacy-business-id.util';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  ForbiddenException,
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
import {
  ACCOUNT_ORDER_STATUS_FILTERS,
  CustomerMeService,
  type AccountOrderStatusFilter,
} from './customer-me.service';
import { EndCustomerDataExportService } from './end-customer-data-export.service';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';
import { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';
import {
  EndCustomerNoticeDto,
  EndCustomerNoticeResponseDto,
  EndCustomerProfileResponseDto,
} from './dto/notice.dto';
import { CustomerPlacesResponseDto } from './dto/places.dto';
import { GuestLoyaltyResponseDto } from './dto/loyalty.dto';
import { ApiOkResponse } from '@nestjs/swagger';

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
  @ApiOkResponse({ type: EndCustomerProfileResponseDto })
  async profile(
    @EndCustomer() ec: { id: string },
  ): Promise<EndCustomerProfileResponseDto> {
    return this.service.getProfile(ec.id);
  }

  /**
   * The guest's own loyalty accounts (CX13): balance, value, tier and
   * progress, recent moves and how to earn and use points, per business.
   * `business=<slug>` keeps one (the points line on its guest pages).
   */
  @Get('loyalty')
  @ApiOkResponse({ type: GuestLoyaltyResponseDto })
  async loyalty(
    @EndCustomer() ec: { id: string },
    @Query('business') business?: string,
  ): Promise<GuestLoyaltyResponseDto> {
    // Loyalty enrolment follows the account: 18+ and the notice first.
    await this.service.assertNoticeAccepted(ec.id);
    const slug =
      typeof business === 'string' && business ? business : undefined;
    const opts = slug ? { slug } : {};
    return {
      loyalty: await this.service.getLoyalty(ec.id, opts),
      notCollecting: await this.service.getLoyaltyNotCollecting(ec.id, opts),
    };
  }

  /**
   * Accept the storefront notice and declare age (compliance PR-5, DPDP s.9).
   * Under 18: the account is refused. One that never declared 18+ (a new
   * sign-up) is erased at once: we may not hold it. One that declared 18+
   * before goes through the normal 30-day deletion, so a mistaken tap after
   * a notice update can still be cancelled. Either way the client signs out
   * on the 403, and a PII-free platform audit row records the refusal.
   */
  @Post('notice')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60000, limit: 10 } })
  @ApiOkResponse({ type: EndCustomerNoticeResponseDto })
  async acceptNotice(
    @EndCustomer() ec: { id: string },
    @Body() dto: EndCustomerNoticeDto,
  ): Promise<EndCustomerNoticeResponseDto> {
    if (!dto.adult) {
      const declaredBefore = await this.service.hasDeclaredAdult(ec.id);
      if (declaredBefore) {
        await this.anonymization.requestDeletion(ec.id);
      } else {
        await this.anonymization.anonymizeEndCustomer(ec.id);
      }
      await this.service.recordUnderAgeRefusal(
        ec.id,
        declaredBefore ? 'scheduled' : 'erased',
      );
      throw new ForbiddenException({
        code: 'UNDER_MINIMUM_AGE',
        message: declaredBefore
          ? 'Accounts are for people aged 18 or older, so this account will be deleted in 30 days. Sign in and cancel from your account if this was a mistake.'
          : 'Accounts are for people aged 18 or older, so this account has been deleted. You can still order as a guest where the restaurant allows it.',
      });
    }
    return this.service.acceptNotice(ec.id, dto.noticeVersion);
  }

  /**
   * The businesses this account ordered from, newest first (CX3, the
   * customer hub). Only the caller's own per-business rows.
   */
  @Get('places')
  @ApiOkResponse({ type: CustomerPlacesResponseDto })
  async places(
    @EndCustomer() ec: { id: string },
  ): Promise<CustomerPlacesResponseDto> {
    return this.service.getPlaces(ec.id);
  }

  /**
   * The account's orders, newest first. `business` (or the older `slug`)
   * keeps one business; `live=1` keeps the orders still moving that this
   * account placed (CX3: the hub and the live-order pill); `status`
   * (`active` | `completed` | `cancelled`, CX4) is the history filter. An
   * unknown status is ignored (the whole list).
   */
  @Get('orders')
  async orders(
    @EndCustomer() ec: { id: string },
    @Query('slug') slug?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitStr?: string,
    @Query('live') liveStr?: string,
    @Query('business') business?: string,
    @Query('status') statusStr?: string,
  ) {
    // A repeated query key arrives as an array: only a single value counts.
    const one = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const limitOne = one(limitStr);
    const limit = limitOne ? Number.parseInt(limitOne, 10) : undefined;
    const live = liveStr === '1' || liveStr === 'true';
    const statusOne = one(statusStr);
    const status = (ACCOUNT_ORDER_STATUS_FILTERS as readonly string[]).includes(
      statusOne ?? '',
    )
      ? (statusOne as AccountOrderStatusFilter)
      : undefined;
    return this.service.getOrders(ec.id, {
      slug: one(business) ?? one(slug),
      cursor: one(cursor),
      limit,
      ...(live && { live }),
      ...(status && { status }),
    });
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
    // Rows keep `restaurantId` beside `businessId` in the file for one export-format
    // version (FND-2, docs/compliance/data-export-format.md); dropped in FND-3.
    return withLegacyBusinessId(await this.exportService.generateExport(ec.id));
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
