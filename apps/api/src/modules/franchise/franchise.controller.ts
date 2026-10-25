import {
  Controller,
  Post,
  Get,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  Header,
  NotFoundException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { FranchiseService } from './franchise.service';
import { CreateBusinessDto } from 'src/modules/business';
import {
  CreateFranchiseDto,
  UpdateFranchiseDto,
  AddBusinessToFranchiseDto,
  InviteFranchiseUserDto,
  UpdateFranchiseUserDto,
  SetFranchiseUserOutletsDto,
  SyncMenuDto,
  FranchiseSettingsDto,
  FranchiseAnalyticsQueryDto,
  FranchiseCompareQueryDto,
  FranchiseAuditQueryDto,
  FranchiseAnalyticsResponseDto,
  FranchiseCompareResponseDto,
  FranchiseAuditTrailResponseDto,
  BrandLinkResponseDto,
  HqMemberListResponseDto,
} from './dto';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Sanitize, UserSession } from 'src/lib/common';

// TODO(pricing v3 §3.9): franchise routes have no :businessId, so the
// `franchise` plan gate (ENTERPRISE) lands with `Franchise.contractTier`,
// checked in validateFranchiseAccess, in the franchise plan's F4 PR
// (tmp-inv/franchise-plan.md). Not gated in P4 on purpose.
@Controller('franchise')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class FranchiseController {
  constructor(private franchiseService: FranchiseService) {}

  @Post()
  async create(
    @Body() dto: CreateFranchiseDto,
    @Session() session: UserSession,
  ) {
    const franchise = await this.franchiseService.create(dto, session.user.id);
    return { message: 'Franchise created successfully', franchise };
  }

  @Get()
  async listUserFranchises(@Session() session: UserSession) {
    const franchises = await this.franchiseService.getUserFranchises(
      session.user.id,
    );
    return { franchises };
  }

  @Get(':id')
  async getById(@Param('id') id: string, @Session() session: UserSession) {
    const franchise = await this.franchiseService.findByIdOrFail(id);
    const role = await this.franchiseService.resolveReadAccess(
      session.user.id,
      franchise,
    );
    // RX-36: Enterprise coverage counts (`writable` = HQ changes allowed).
    const coverage = await this.franchiseService.getCoverageSummary(
      franchise.id,
      session.user.id,
      role,
    );
    return {
      franchise: this.franchiseService.forRole(franchise, role),
      userRole: role,
      coverage,
    };
  }

  @Get('slug/:slug')
  async getBySlug(
    @Param('slug') slug: string,
    @Session() session: UserSession,
  ) {
    const franchise = await this.franchiseService.findBySlug(slug);
    if (!franchise) {
      throw new NotFoundException('Franchise not found');
    }
    // BE-33: the founding owner can still open a suspended franchise.
    const role = await this.franchiseService.resolveReadAccess(
      session.user.id,
      franchise,
    );
    // RX-36: Enterprise coverage counts (`writable` = HQ changes allowed).
    const coverage = await this.franchiseService.getCoverageSummary(
      franchise.id,
      session.user.id,
      role,
    );
    return {
      franchise: this.franchiseService.forRole(franchise, role),
      userRole: role,
      coverage,
    };
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateFranchiseDto,
    @Session() session: UserSession,
  ) {
    const franchise = await this.franchiseService.update(
      id,
      dto,
      session.user.id,
    );
    return { message: 'Franchise updated successfully', franchise };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async delete(@Param('id') id: string, @Session() session: UserSession) {
    const { unlinked } = await this.franchiseService.delete(
      id,
      session.user.id,
    );
    return { message: 'Franchise deleted successfully', unlinked };
  }

  /** RX-35: finish a draft brand (needs an outlet; owners only). */
  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Finish a draft brand' })
  async complete(@Param('id') id: string, @Session() session: UserSession) {
    const franchise = await this.franchiseService.complete(id, session.user.id);
    return { franchise };
  }

  // ==================== Business Management ====================

  @Get(':id/businesses')
  async getBusinesses(
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const businesses = await this.franchiseService.getBusinesses(
      id,
      session.user.id,
    );
    return { businesses };
  }

  @Post(':id/businesses')
  async addBusiness(
    @Param('id') id: string,
    @Body() dto: AddBusinessToFranchiseDto,
    @Session() session: UserSession,
  ) {
    const business = await this.franchiseService.addBusiness(
      id,
      dto,
      session.user.id,
    );
    return { message: 'Business added to franchise', business };
  }

  /**
   * Create a new location under this franchise.
   *
   * Takes the same validated `CreateBusinessDto` as `POST /business`. It was
   * previously typed as an inline object literal, which meant class-validator
   * had no metadata to work with and `address`/`contact`/`settings` reached
   * Prisma as entirely unvalidated JSON.
   */
  @Post(':id/businesses/create')
  async createBusiness(
    @Param('id') id: string,
    @Body() dto: CreateBusinessDto,
    @Session() session: UserSession,
  ) {
    const business = await this.franchiseService.createBusiness(
      id,
      dto,
      session.user.id,
    );
    return { message: 'Business created under franchise', business };
  }

  @Delete(':id/businesses/:businessId')
  @HttpCode(HttpStatus.OK)
  async removeBusiness(
    @Param('id') id: string,
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    await this.franchiseService.removeBusiness(id, businessId, session.user.id);
    return { message: 'Business removed from franchise' };
  }

  // ==================== Staff Management ====================

  /** RX-42: the roster as the caller may see it (`visibleRoster`). */
  @Get(':id/staff')
  @ApiOkResponse({ type: HqMemberListResponseDto })
  async getStaff(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<HqMemberListResponseDto> {
    const staff = await this.franchiseService.getStaff(id, session.user.id);
    return { staff };
  }

  @Post(':id/staff')
  async inviteStaff(
    @Param('id') id: string,
    @Body() dto: InviteFranchiseUserDto,
    @Session() session: UserSession,
  ) {
    const member = await this.franchiseService.inviteStaff(
      id,
      dto,
      session.user.id,
    );
    return { message: 'Staff member invited', member };
  }

  /**
   * RX-34: replace an area manager's outlets (franchise owners only). The
   * member is MANAGER at those outlets (a franchisee outlet only with
   * `hq_access = manager`) and nowhere else.
   */
  @Put(':id/staff/:userId/outlets')
  @ApiOperation({ summary: "Set an area manager's outlets" })
  async setStaffOutlets(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @Body() dto: SetFranchiseUserOutletsDto,
    @Session() session: UserSession,
  ) {
    return this.franchiseService.setStaffOutlets(
      id,
      targetUserId,
      dto.businessIds,
      session.user.id,
    );
  }

  @Patch(':id/staff/:userId')
  async updateStaff(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @Body() dto: UpdateFranchiseUserDto,
    @Session() session: UserSession,
  ) {
    const member = await this.franchiseService.updateStaff(
      id,
      targetUserId,
      dto,
      session.user.id,
    );
    return { message: 'Staff member updated', member };
  }

  @Delete(':id/staff/:userId')
  @HttpCode(HttpStatus.OK)
  async removeStaff(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @Session() session: UserSession,
  ) {
    await this.franchiseService.removeStaff(id, targetUserId, session.user.id);
    return { message: 'Staff member removed' };
  }

  // ==================== Analytics ====================

  /**
   * Sales per outlet on its own clock and currency, and totals per currency
   * (B4). `from`/`to` are local `YYYY-MM-DD` dates, ≤ 366 days.
   */
  @Get(':id/analytics')
  @ApiOkResponse({ type: FranchiseAnalyticsResponseDto })
  async getAnalytics(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: FranchiseAnalyticsQueryDto,
  ): Promise<FranchiseAnalyticsResponseDto> {
    const analytics = await this.franchiseService.getAggregatedAnalytics(
      id,
      session.user.id,
      query,
    );
    return { analytics };
  }

  /** Outlets compared with the previous period, per currency (B4). */
  @Get(':id/analytics/compare')
  @ApiOkResponse({ type: FranchiseCompareResponseDto })
  async getLocationComparison(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: FranchiseCompareQueryDto,
  ): Promise<FranchiseCompareResponseDto> {
    const comparison = await this.franchiseService.getLocationComparison(
      id,
      session.user.id,
      query,
    );
    return { comparison };
  }

  // ==================== Settings ====================

  /** 409 FEATURE_UNAVAILABLE until the central menu (F7, B3). */
  @Patch(':id/settings')
  async updateSettings(
    @Param('id') id: string,
    @Body() settings: FranchiseSettingsDto,
    @Session() session: UserSession,
  ): Promise<never> {
    return this.franchiseService.updateSettings(id, settings, session.user.id);
  }

  /**
   * Deprecated (CAT-8b): a thin alias of "link every outlet to the brand
   * catalog" (`sync-menu`). The body is ignored; nothing is copied. Edit the
   * brand menu through `/franchise/:franchiseId/catalog`.
   */
  @Patch(':id/menu-template')
  @Header('Deprecation', 'true')
  @ApiOperation({ deprecated: true })
  @ApiOkResponse({ type: BrandLinkResponseDto })
  async updateMenuTemplate(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<BrandLinkResponseDto> {
    return this.franchiseService.updateMenuTemplate(
      id,
      undefined,
      session.user.id,
    );
  }

  /** 409 FEATURE_UNAVAILABLE until the central menu (F7, B3). */
  @Post(':id/sync-settings')
  async syncSettings(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<never> {
    return this.franchiseService.syncSettingsToLocations(id, session.user.id);
  }

  // ==================== Audit Trail ====================

  /** HQ activity (B5): allowlisted fields only, paged and filtered. */
  @Get(':id/audit-trail')
  @ApiOkResponse({ type: FranchiseAuditTrailResponseDto })
  async getAuditTrail(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: FranchiseAuditQueryDto,
  ): Promise<FranchiseAuditTrailResponseDto> {
    return this.franchiseService.getAuditTrail(id, session.user.id, query);
  }

  // ==================== Menu Sync ====================

  /**
   * Deprecated (CAT-8b): "link these outlets (default: all) to the brand
   * catalog". Outlets read the brand rows directly (shared ids), so this
   * copies nothing: it bumps each outlet's catalog revision so its devices
   * refetch, and says which outlets get the brand (same currency).
   */
  @Post(':id/sync-menu')
  @Header('Deprecation', 'true')
  @ApiOperation({ deprecated: true })
  @ApiCreatedResponse({ type: BrandLinkResponseDto })
  async syncMenu(
    @Param('id') id: string,
    @Body() dto: SyncMenuDto,
    @Session() session: UserSession,
  ): Promise<BrandLinkResponseDto> {
    return this.franchiseService.pushMenuToLocations(
      id,
      session.user.id,
      dto.locationIds,
    );
  }
}
