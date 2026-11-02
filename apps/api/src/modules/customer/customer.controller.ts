import { withLegacyBusinessId } from 'src/lib/common/utils/legacy-business-id.util';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { CustomerService } from './customer.service';
import { CustomerConsentService } from './customer-consent.service';
import { CustomerMergeService } from './customer-merge.service';
import { CustomerDsrService } from './customer-dsr.service';
import {
  CreateCustomerDto,
  CustomerListQueryDto,
  CustomerDataExportQueryDto,
  EraseCustomerDto,
  MergeCustomersDto,
  MergePreviewQueryDto,
  PhoneLookupDto,
  RecordCustomerConsentDto,
  SearchCustomersDto,
  UpdateCustomerDto,
  CustomerActivityResponseDto,
  CustomerConsentListResponseDto,
  CustomerConsentNoticeDto,
  CustomerDataExportDto,
  CustomerInsightsResponseDto,
  CustomerListResponseDto,
  CustomerLookupResponseDto,
  CustomerOrdersResponseDto,
  CustomerProfileResponseDto,
  CustomerRecordResponseDto,
  CustomerStatsResponseDto,
  DuplicatePairsResponseDto,
  EraseResultResponseDto,
  MergePreviewResponseDto,
  MergeResultResponseDto,
  RecordCustomerConsentResponseDto,
} from './dto';
import {
  AllowClosingBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  generateCsv,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';
import type { CustomerViewer } from './customer-view';

/*
 * CUSTOMER_PII_ROLES (SA/FO/OWNER/MANAGER/STAFF): STAFF is included on
 * purpose, because the POS picker looks customers up at the till. They see
 * masked contact details in lists (≤ 25 a page) and full details only on an
 * opened profile, which is audited (customers-brief D8, BE-CUS-23). ACCOUNTANT
 * is excluded: its remit is the shape of the business, not the people in it.
 *
 * CUSTOMER_MANAGER_ROLES (SA/FO/OWNER/MANAGER): merge, erase, export, consent
 * writes and delete are not till work (§3). They equal the `@ocopus/domain`
 * lists of the same names (customer.controller.spec asserts it); they are
 * spelled out here because the capability generator reads them statically.
 */
const CUSTOMER_PII_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

const CUSTOMER_MANAGER_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

const ctxOf = (req: any) => ({
  ipAddress: req.ip,
  userAgent: req.headers['user-agent'],
});

function viewerOf(session: UserSession, bu: RequestBusinessUser): CustomerViewer {
  return { userId: session.user.id, role: bu?.role ?? '' };
}

/**
 * Every endpoint on this controller requires a role, because the guard treats
 * an absent `@BusinessRoles` as "no restriction". The class-level decorator
 * means a handler added tomorrow inherits this floor and has to opt out
 * deliberately.
 *
 * Static paths (`search`, `stats`, `merge`, …) are declared before
 * `:customerId`, and `:customerId` is a UUID (ParseUUIDPipe), so a sibling
 * path such as `segments` can never be read as a customer id (BE-CUS-11).
 * `SegmentController` is also registered first in `CustomerModule`.
 */
@Controller('business/:businessId/customers')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
// FND-2: customer records are Prisma rows; they keep the deprecated
// `restaurantId` beside `businessId` (CustomerRecordDto) until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
@BusinessRoles(...CUSTOMER_PII_ROLES)
export class CustomerController {
  constructor(
    private readonly customerService: CustomerService,
    private readonly consentService: CustomerConsentService,
    private readonly mergeService: CustomerMergeService,
    private readonly dsrService: CustomerDsrService,
  ) {}

  @Post()
  @ApiOkResponse({ type: CustomerRecordResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCustomerDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.customerService.create(businessId, dto, viewerOf(session, bu), ctxOf(req));
  }

  /** Filters and paging only; a search term goes in `POST …/search` (D9). */
  @Get()
  @ApiOkResponse({ type: CustomerListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: CustomerListQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.customerService.list(businessId, query, viewerOf(session, bu));
  }

  /**
   * Search by name or by the full phone or email. A POST so the term never
   * lands in a URL, an access log or the browser history (D9).
   */
  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CustomerListResponseDto })
  async search(
    @Param('businessId') businessId: string,
    @Body() dto: SearchCustomersDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const { term, ...query } = dto;
    return this.customerService.list(businessId, query, viewerOf(session, bu), term);
  }

  /** POS: find one customer by phone (body, not URL). */
  @Post('lookup')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60_000, limit: 60 } })
  @ApiOkResponse({ type: CustomerLookupResponseDto })
  async lookup(
    @Param('businessId') businessId: string,
    @Body() dto: PhoneLookupDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.customerService.lookupByPhone(businessId, dto.phone, viewerOf(session, bu), ctxOf(req));
  }

  /**
   * The figure strip: counts only, no personal data, so ACCOUNTANT (who holds
   * `analytics:view`) can read it.
   */
  @Get('stats')
  @BusinessRoles(...CUSTOMER_PII_ROLES, USER_ROLES.ACCOUNTANT)
  @ApiOkResponse({ type: CustomerStatsResponseDto })
  async getStats(@Param('businessId') businessId: string) {
    return this.customerService.getStats(businessId);
  }

  /**
   * Who comes back (UI-4e): new vs returning customers by month and recency ×
   * frequency buckets. Counts only, no personal data: the figure strip's roles.
   */
  @Get('activity')
  @Throttle({ medium: { ttl: 60_000, limit: 20 } })
  @BusinessRoles(...CUSTOMER_PII_ROLES, USER_ROLES.ACCOUNTANT)
  @ApiOkResponse({ type: CustomerActivityResponseDto })
  async getActivity(@Param('businessId') businessId: string) {
    return this.customerService.getActivity(businessId);
  }

  /**
   * Insights: net spend, business-timezone month, top customers by name only
   * (no phone). Not cached: a cached copy outlived customer edits (BE-CUS-37).
   * Lifetime value and top spenders are money figures: MANAGER+ only, never
   * STAFF (ACCOUNTANT stays off the customer book).
   */
  @Get('insights')
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: CustomerInsightsResponseDto })
  async getInsights(@Param('businessId') businessId: string) {
    return this.customerService.getCustomerInsights(businessId);
  }

  /** Bulk CSV of the customer book: managers only, audited (BE-CUS-36). */
  @Get('export')
  @AllowClosingBusiness()
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @Throttle({ medium: { ttl: 60_000, limit: 5 } })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  async exportCsv(
    @Param('businessId') businessId: string,
    @Query() query: CustomerListQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const rows = await this.customerService.exportCsv(
      businessId,
      query,
      viewerOf(session, bu),
      ctxOf(req),
    );
    const headers = [
      'Name',
      'Phone',
      'Phone last 4',
      'Email',
      'Email marketing',
      'Status',
      'Tags',
      'Created',
    ];
    const csv = generateCsv(
      headers,
      rows.map((c) => [
        c.name,
        c.phone,
        c.phoneLast4,
        c.email,
        c.emailMarketing,
        c.status,
        c.tags.join('; '),
        c.createdAt.toISOString().split('T')[0],
      ]),
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="customers-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  /** Possible duplicate pairs (names and last-4 only). */
  @Get('duplicates')
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: DuplicatePairsResponseDto })
  async duplicates(@Param('businessId') businessId: string) {
    return this.customerService.duplicates(businessId);
  }

  /** The notice shown before recording email consent, for this business. */
  @Get('consent-notice')
  @ApiOkResponse({ type: CustomerConsentNoticeDto })
  async consentNotice(@Param('businessId') businessId: string) {
    return this.consentService.notice(businessId);
  }

  @Get('merge/preview')
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: MergePreviewResponseDto })
  async mergePreview(
    @Param('businessId') businessId: string,
    @Query() query: MergePreviewQueryDto,
  ) {
    return this.mergeService.preview(businessId, query.survivorId, query.duplicateId);
  }

  @Post('merge')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: MergeResultResponseDto })
  async merge(
    @Param('businessId') businessId: string,
    @Body() dto: MergeCustomersDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.mergeService.merge(businessId, dto, viewerOf(session, bu), ctxOf(req));
  }

  /** The profile. Opening it is audited (`customer.view`) and throttled. */
  @Get(':customerId')
  @Throttle({ medium: { ttl: 60_000, limit: 60 } })
  @ApiOkResponse({ type: CustomerProfileResponseDto })
  async findById(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.customerService.profile(businessId, customerId, viewerOf(session, bu), ctxOf(req));
  }

  /** The latest orders; each `total` is null for STAFF (no money figures). */
  @Get(':customerId/orders')
  @ApiOkResponse({ type: CustomerOrdersResponseDto })
  async listOrders(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.customerService.listOrders(
      businessId,
      customerId,
      10,
      canSeeRevenue(bu?.role),
    );
  }

  /** Consent state and history; PII-free, so STAFF read it too. */
  @Get(':customerId/consents')
  @ApiOkResponse({ type: CustomerConsentListResponseDto })
  async listConsents(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return this.consentService.list(businessId, customerId);
  }

  @Post(':customerId/consents')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: RecordCustomerConsentResponseDto })
  async recordConsent(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: RecordCustomerConsentDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.consentService.record(businessId, customerId, dto, viewerOf(session, bu), ctxOf(req));
  }

  /** Everything held about this customer, as JSON. Never cached. */
  @Get(':customerId/data-export')
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @Throttle({ medium: { ttl: 60_000, limit: 5 } })
  @ApiOkResponse({ type: CustomerDataExportDto })
  async dataExport(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
    @Res({ passthrough: true }) res: Response,
    @Query() query: CustomerDataExportQueryDto,
  ) {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="customer-${customerId}.json"`,
    });
    // Rows keep `restaurantId` beside `businessId` in the file for one export-format
    // version (FND-2, docs/compliance/data-export-format.md); dropped in FND-3.
    return withLegacyBusinessId(
      await this.dsrService.exportData(businessId, customerId, viewerOf(session, bu), {
        ...ctxOf(req),
        requestId: query.requestId,
      }),
    );
  }

  @Post(':customerId/erase')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  @ApiOkResponse({ type: EraseResultResponseDto })
  async erase(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: EraseCustomerDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.dsrService.erase(
      businessId,
      customerId,
      dto.confirmName,
      viewerOf(session, bu),
      { ...ctxOf(req), requestId: dto.requestId },
    );
  }

  @Patch(':customerId')
  @ApiOkResponse({ type: CustomerRecordResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: UpdateCustomerDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Req() req: any,
  ) {
    return this.customerService.update(businessId, customerId, dto, viewerOf(session, bu), ctxOf(req));
  }

  /** Hard delete, only with no history (otherwise 409 → erase). */
  @Delete(':customerId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...CUSTOMER_MANAGER_ROLES)
  async delete(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.customerService.delete(businessId, customerId, session.user.id, ctxOf(req));
  }
}
