import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import {
  CreateFranchiseDto,
  UpdateFranchiseDto,
  AddBusinessToFranchiseDto,
  InviteFranchiseUserDto,
  UpdateFranchiseUserDto,
} from './dto';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { mergeMoney } from 'src/lib/common/utils';
import { BusinessService } from 'src/modules/business';
import type { CreateBusinessDto } from 'src/modules/business';
import { SubscriptionService } from 'src/modules/subscription';
import { CloudinaryService } from 'src/lib/common/upload';

/**
 * Franchise-level roles, as stored on `FranchiseUser.role`.
 *
 * `MEMBER` = anyone with an active membership; used to gate *reads*.
 * `OWNER`  = mutating operations. Franchise `manager`/`viewer` are accepted at
 * the invite boundary but currently grant read access only.
 */
export const FRANCHISE_ROLES = {
  OWNER: ['franchise_owner'],
  MEMBER: ['franchise_owner', 'manager', 'viewer'],
} as const;

@Injectable()
export class FranchiseService {
  private readonly logger = new Logger(FranchiseService.name);

  constructor(
    private prisma: PrismaService,
    private businessService: BusinessService,
    private subscriptionService: SubscriptionService,
    private cloudinaryService: CloudinaryService,
  ) {}

  /**
   * Resolve an incoming franchise logo to a storable value.
   *
   * A `data:` URI is uploaded to Cloudinary and replaced by its URL -- writing
   * the raw base64 straight to the `Franchise.logo` column (as this path used
   * to) inlines a multi-hundred-KB blob into every row and every franchise
   * list response. `blob:` URLs are browser-only and cannot be fetched here.
   * An empty string clears the logo; anything else is already a URL.
   */
  private async processLogo(logo?: string): Promise<string | undefined> {
    if (logo === undefined) return undefined;

    if (logo.startsWith('blob:')) {
      throw new BadRequestException(
        'Blob URLs are not supported. Please upload the image as base64 data.',
      );
    }

    if (logo.startsWith('data:')) {
      const uploadResult = await this.cloudinaryService.uploadImage(
        logo,
        'franchise-logos',
      );
      return uploadResult.url;
    }

    return logo;
  }

  async create(dto: CreateFranchiseDto, ownerId: string) {
    // Plan gate. This endpoint previously had no authorization of any kind --
    // any authenticated session could create unlimited franchises, on any plan
    // including free. A franchise is inherently multi-location, so eligibility
    // is the plan's own multi-location allowance rather than a separate flag.
    const access =
      await this.subscriptionService.checkMultiLocationAccess(ownerId);
    if (!access.allowed) {
      throw new ForbiddenException(
        access.message ||
          'Your current plan does not support franchises. Please upgrade.',
      );
    }

    const slug = await this.generateSlug(dto.name);

    // Upload before opening the transaction -- a Cloudinary round trip inside
    // one would hold the connection open for the length of a network call.
    const logo = await this.processLogo(dto.logo);

    const franchise = await this.prisma.$transaction(async (tx) => {
      const f = await tx.franchise.create({
        data: {
          name: dto.name,
          slug,
          ownerId,
          description: dto.description,
          logo,
          settings: (dto.settings || {}) as Prisma.InputJsonValue,
          branding: dto.branding as Prisma.InputJsonValue | undefined,
        },
      });

      // Create FranchiseUser for the owner
      await tx.franchiseUser.create({
        data: {
          franchiseId: f.id,
          userId: ownerId,
          role: USER_ROLES.FRANCHISE_OWNER,
          status: 'active',
          permissions: getRolePermissions(USER_ROLES.FRANCHISE_OWNER),
        },
      });

      return f;
    });

    this.logger.log(
      `Franchise created: ${franchise.name} (${franchise.id}) by user ${ownerId}`,
    );
    return franchise;
  }

  async findById(id: string) {
    return this.prisma.franchise.findUnique({
      where: { id },
      include: {
        _count: { select: { businesses: true, staff: true } },
      },
    });
  }

  async findByIdOrFail(id: string) {
    const franchise = await this.findById(id);
    if (!franchise) {
      throw new NotFoundException(`Franchise with ID ${id} not found`);
    }
    return franchise;
  }

  async findBySlug(slug: string) {
    return this.prisma.franchise.findUnique({
      where: { slug },
      include: {
        _count: { select: { businesses: true, staff: true } },
      },
    });
  }

  async getUserFranchises(userId: string) {
    const franchiseUsers = await this.prisma.franchiseUser.findMany({
      where: { userId, status: 'active' },
      include: {
        franchise: {
          include: {
            _count: { select: { businesses: true, staff: true } },
          },
        },
      },
      orderBy: { joinedAt: 'desc' },
    });

    return franchiseUsers.map((fu) => ({
      ...fu.franchise,
      userRole: fu.role,
    }));
  }

  async update(id: string, dto: UpdateFranchiseDto, userId: string) {
    await this.validateFranchiseAccess(userId, id, ['franchise_owner']);

    const updateData: Prisma.FranchiseUpdateInput = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.logo !== undefined) {
      // Empty string is an explicit "remove the logo".
      const logo = await this.processLogo(dto.logo);
      updateData.logo = logo === '' ? null : logo;
    }
    if (dto.status !== undefined) updateData.status = dto.status;
    if (dto.settings !== undefined)
      updateData.settings = dto.settings as Prisma.InputJsonValue;
    if (dto.branding !== undefined)
      updateData.branding = dto.branding as Prisma.InputJsonValue;

    const franchise = await this.prisma.franchise.update({
      where: { id },
      data: updateData,
      include: {
        _count: { select: { businesses: true, staff: true } },
      },
    });

    this.logger.log(
      `Franchise updated: ${franchise.name} (${franchise.id}) by user ${userId}`,
    );
    return franchise;
  }

  async delete(id: string, userId: string) {
    await this.validateFranchiseAccess(userId, id, ['franchise_owner']);

    await this.prisma.franchise.update({
      where: { id },
      data: { status: 'deleted' },
    });

    this.logger.log(`Franchise ${id} soft-deleted by user ${userId}`);
  }

  // ==================== Business Management ====================

  async addBusiness(
    franchiseId: string,
    dto: AddBusinessToFranchiseDto,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const business = await this.prisma.restaurant.findUnique({
      where: { id: dto.businessId },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    if (business.franchiseId) {
      throw new ConflictException('Business is already part of a franchise');
    }

    // Verify the user owns the business
    if (business.ownerId !== userId) {
      throw new ForbiddenException(
        'You can only add businesses you own to a franchise',
      );
    }

    const updated = await this.prisma.restaurant.update({
      where: { id: dto.businessId },
      data: {
        franchiseId,
        configSource: dto.configSource || 'hybrid',
      },
    });

    this.logger.log(
      `Business ${dto.businessId} added to franchise ${franchiseId}`,
    );
    return updated;
  }

  /**
   * Creates a new location under this franchise.
   *
   * Delegates to `BusinessService.create` rather than writing the row here.
   * The hand-rolled version this replaces silently skipped everything the
   * normal create path does: the location-limit check, the Cloudinary logo
   * upload, `logo`/`subType` support, default `enabledFeatures` (children were
   * created with `[]`), the audit log, expense-category seeding, and the
   * currency/timezone column mirroring -- so an international franchise's
   * locations all landed on the INR/UTC schema defaults regardless of what
   * was in `settings`.
   *
   * The frontend had already routed around this by calling `POST /business`
   * then attaching, which is what made a failed attach able to orphan a
   * business. With the franchise context threaded through, that whole
   * two-step dance goes away.
   */
  async createBusiness(
    franchiseId: string,
    dto: CreateBusinessDto,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      USER_ROLES.FRANCHISE_OWNER,
    ]);

    const business = await this.businessService.create(dto, userId, {
      franchiseId,
      configSource: 'hybrid',
    });

    this.logger.log(
      `Business ${business.id} created under franchise ${franchiseId}`,
    );
    return business;
  }

  async removeBusiness(
    franchiseId: string,
    businessId: string,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const business = await this.prisma.restaurant.findFirst({
      where: { id: businessId, franchiseId },
    });

    if (!business) {
      throw new NotFoundException('Business not found in this franchise');
    }

    await this.prisma.restaurant.update({
      where: { id: businessId },
      data: { franchiseId: null, configSource: 'local' },
    });

    this.logger.log(
      `Business ${businessId} removed from franchise ${franchiseId}`,
    );
  }

  async getBusinesses(franchiseId: string, userId: string) {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );

    return this.prisma.restaurant.findMany({
      where: { franchiseId, status: { not: 'deleted' } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ==================== Staff Management ====================

  async getStaff(franchiseId: string, userId: string) {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );

    return this.prisma.franchiseUser.findMany({
      where: { franchiseId },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
      },
      orderBy: { joinedAt: 'desc' },
    });
  }

  async inviteStaff(
    franchiseId: string,
    dto: InviteFranchiseUserDto,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (!user) {
      throw new NotFoundException(`User with email ${dto.email} not found`);
    }

    const existing = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId: user.id } },
    });

    if (existing) {
      throw new ConflictException('User is already a member of this franchise');
    }

    const franchiseUser = await this.prisma.franchiseUser.create({
      data: {
        franchiseId,
        userId: user.id,
        role: dto.role,
        status: 'active',
        permissions: dto.permissions || [],
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
      },
    });

    this.logger.log(
      `User ${user.id} invited to franchise ${franchiseId} as ${dto.role}`,
    );
    return franchiseUser;
  }

  async updateStaff(
    franchiseId: string,
    targetUserId: string,
    dto: UpdateFranchiseUserDto,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const franchiseUser = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
    });

    if (!franchiseUser) {
      throw new NotFoundException('Staff member not found in this franchise');
    }

    // Prevent modifying the owner's own record
    if (
      franchiseUser.role === USER_ROLES.FRANCHISE_OWNER &&
      targetUserId !== userId
    ) {
      throw new ForbiddenException('Cannot modify another franchise owner');
    }

    const updateData: Record<string, unknown> = {};
    if (dto.role !== undefined) updateData.role = dto.role;
    if (dto.permissions !== undefined) updateData.permissions = dto.permissions;
    if (dto.status !== undefined) updateData.status = dto.status;

    return this.prisma.franchiseUser.update({
      where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
      data: updateData,
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
      },
    });
  }

  async removeStaff(franchiseId: string, targetUserId: string, userId: string) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const franchiseUser = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
    });

    if (!franchiseUser) {
      throw new NotFoundException('Staff member not found in this franchise');
    }

    if (franchiseUser.role === USER_ROLES.FRANCHISE_OWNER) {
      throw new ForbiddenException('Cannot remove a franchise owner');
    }

    await this.prisma.franchiseUser.delete({
      where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
    });

    this.logger.log(
      `User ${targetUserId} removed from franchise ${franchiseId}`,
    );
  }

  // ==================== Analytics ====================

  async getAggregatedAnalytics(
    franchiseId: string,
    userId: string,
    dateRange?: { start: Date; end: Date },
  ) {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );

    const businesses = await this.prisma.restaurant.findMany({
      where: { franchiseId, status: 'active' },
      select: { id: true, name: true, currency: true },
    });

    const businessIds = businesses.map((b) => b.id);

    const where: Record<string, unknown> = {
      restaurantId: { in: businessIds },
      deletedAt: null,
    };

    if (dateRange) {
      where.createdAt = { gte: dateRange.start, lte: dateRange.end };
    }

    const [orderCount, orders] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        select: { restaurantId: true, pricing: true },
      }),
    ]);

    const locationMap = new Map<string, { revenue: number; orders: number }>();

    for (const biz of businesses) {
      locationMap.set(biz.id, { revenue: 0, orders: 0 });
    }

    for (const order of orders) {
      const pricing = order.pricing as { total?: number } | null;
      const amount = pricing?.total || 0;

      const loc = locationMap.get(order.restaurantId);
      if (loc) {
        loc.revenue += amount;
        loc.orders += 1;
      }
    }

    // A franchise can span countries -- Mumbai bills INR, Dubai bills AED --
    // so the rollup total is per-currency. Each *location* is single-currency,
    // so its own revenue stays a scalar and carries its code alongside.
    // Accumulating a single `totalRevenue` here added dirhams to rupees.
    const totalRevenue = mergeMoney(
      ...businesses.map((b) => ({
        [b.currency]: locationMap.get(b.id)?.revenue ?? 0,
      })),
    );

    const staffCount = await this.prisma.franchiseUser.count({
      where: { franchiseId, status: 'active' },
    });

    return {
      totalRevenue,
      totalOrders: orderCount,
      totalLocations: businessIds.length,
      totalStaff: staffCount,
      locationBreakdown: businesses.map((b) => ({
        businessId: b.id,
        businessName: b.name,
        currency: b.currency,
        revenue: locationMap.get(b.id)?.revenue || 0,
        orders: locationMap.get(b.id)?.orders || 0,
      })),
    };
  }

  /**
   * NOTE: currently an alias of `getAggregatedAnalytics` — the endpoint
   * `/analytics/compare` returns identical data to `/analytics`. Real
   * comparison (ranking, period-over-period, benchmarking) is not implemented.
   * See docs/FRANCHISE-STATUS.md.
   */
  async getLocationComparison(
    franchiseId: string,
    userId: string,
    dateRange?: { start: Date; end: Date },
  ) {
    return this.getAggregatedAnalytics(franchiseId, userId, dateRange);
  }

  // ==================== Settings & Config ====================

  async updateSettings(
    franchiseId: string,
    settings: Record<string, unknown>,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const franchise = await this.findByIdOrFail(franchiseId);
    const currentSettings =
      (franchise.settings as Record<string, unknown>) || {};

    const merged = { ...currentSettings, ...settings } as Prisma.InputJsonValue;

    return this.prisma.franchise.update({
      where: { id: franchiseId },
      data: { settings: merged },
    });
  }

  async updateMenuTemplate(
    franchiseId: string,
    template: Record<string, unknown>,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    return this.prisma.franchise.update({
      where: { id: franchiseId },
      data: { menuTemplate: template as Prisma.InputJsonValue },
    });
  }

  // ==================== Audit Trail ====================

  async getAuditTrail(
    franchiseId: string,
    userId: string,
    options?: { limit?: number; offset?: number },
  ) {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );

    const businesses = await this.prisma.restaurant.findMany({
      where: { franchiseId },
      select: { id: true, name: true },
    });

    const businessIds = businesses.map((b) => b.id);
    const businessNameMap = new Map(businesses.map((b) => [b.id, b.name]));

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { restaurantId: { in: businessIds } },
        orderBy: { createdAt: 'desc' },
        take: options?.limit || 50,
        skip: options?.offset || 0,
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({
        where: { restaurantId: { in: businessIds } },
      }),
    ]);

    return {
      logs: logs.map((log) => ({
        ...log,
        businessName: businessNameMap.get(log.restaurantId) || 'Unknown',
      })),
      total,
    };
  }

  // ==================== Menu Sync ====================

  /**
   * Push the franchise menu template down to its locations.
   *
   * KNOWN LIMITATION: this overwrites `MenuItem.categories` on every existing
   * row at each location. It creates nothing, so a location with no MenuItem
   * rows receives nothing, and a location with N rows gets the template
   * written N times. The `menuTemplate` JSON blob has no defined relation to
   * `MenuItem`, so a correct sync needs the template schema pinned down first.
   * See docs/FRANCHISE-STATUS.md.
   */
  async pushMenuToLocations(
    franchiseId: string,
    userId: string,
    locationIds?: string[],
  ) {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );

    const franchise = await this.findByIdOrFail(franchiseId);
    if (!franchise.menuTemplate) {
      throw new BadRequestException('No menu template configured');
    }

    // Always constrain by franchiseId so a caller-supplied locationIds list
    // can't reach businesses outside this franchise.
    const targets = await this.prisma.restaurant.findMany({
      where: {
        franchiseId,
        status: { not: 'deleted' },
        ...(locationIds ? { id: { in: locationIds } } : {}),
      },
      select: { id: true },
    });

    // One transaction: a mid-sync failure must not leave the franchise
    // half-updated across locations.
    const menuTemplate = franchise.menuTemplate;
    await this.prisma.$transaction(
      targets.map((business) =>
        this.prisma.menuItem.updateMany({
          where: { restaurantId: business.id },
          data: { categories: menuTemplate },
        }),
      ),
    );
    const synced = targets.length;

    this.logger.log(
      `Menu synced to ${synced} location(s) for franchise ${franchiseId}`,
    );
    return { message: `Menu synced to ${synced} location(s)`, synced };
  }

  async syncSettingsToLocations(franchiseId: string, userId: string) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const franchise = await this.findByIdOrFail(franchiseId);
    const businesses = await this.prisma.restaurant.findMany({
      where: { franchiseId, configSource: 'franchise' },
    });

    let synced = 0;
    for (const biz of businesses) {
      await this.prisma.restaurant.update({
        where: { id: biz.id },
        data: { settings: franchise.settings },
      });
      synced++;
    }

    this.logger.log(
      `Synced settings to ${synced} locations for franchise ${franchiseId}`,
    );
    return { synced };
  }

  /**
   * Resolve effective settings for a location, considering franchise defaults
   */
  getEffectiveSettings(
    businessSettings: Record<string, unknown>,
    franchiseSettings: Record<string, unknown> | null,
    configSource: string,
  ): Record<string, unknown> {
    if (!franchiseSettings || configSource === 'local') {
      return businessSettings;
    }
    if (configSource === 'franchise') {
      return franchiseSettings;
    }
    // hybrid: deep merge, location overrides win
    return { ...franchiseSettings, ...businessSettings };
  }

  // ==================== Access Control ====================

  async checkUserAccess(userId: string, franchiseId: string): Promise<boolean> {
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });
    return !!fu;
  }

  async getUserRole(
    userId: string,
    franchiseId: string,
  ): Promise<string | null> {
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });
    return fu?.role || null;
  }

  // ==================== Private Helpers ====================

  /**
   * Throws unless `userId` holds an active franchise membership in one of
   * `allowedRoles`. Public so read paths can gate on `FRANCHISE_ROLES.MEMBER` —
   * every endpoint that takes a franchise id must call this or an equivalent.
   */
  async validateFranchiseAccess(
    userId: string,
    franchiseId: string,
    allowedRoles: readonly string[],
  ) {
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });

    if (!fu) {
      throw new ForbiddenException('You do not have access to this franchise');
    }

    if (!allowedRoles.includes(fu.role)) {
      throw new ForbiddenException(
        'You do not have permission to perform this action',
      );
    }
  }

  private async generateSlug(name: string): Promise<string> {
    const baseSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    let slug = baseSlug;
    let counter = 1;

    while (await this.prisma.franchise.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  }

  private async generateBusinessSlug(name: string): Promise<string> {
    const baseSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    let slug = baseSlug;
    let counter = 1;

    while (await this.prisma.restaurant.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  }
}
