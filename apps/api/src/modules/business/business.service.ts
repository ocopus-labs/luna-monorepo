import { pauseCampaignsForFeatureOff } from 'src/lib/customers/send-safety';
import {
  Injectable,
  Inject,
  forwardRef,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { CATALOG_CHANGE_SCOPES } from '@ocopus/domain';
import { CatalogRepository } from 'src/modules/catalog';
import {
  BUSINESS_CREATED_EVENT,
  BusinessCreatedEvent,
  emitUsageEvent,
} from 'src/lib/events/usage.events';
import { normaliseBusinessHoursInput } from 'src/lib/common/utils/business-hours.util';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma';
import { CloudinaryService } from 'src/lib/common/upload';
import {
  CreateBusinessDto,
  UpdateBusinessDto,
  UpdateBusinessSettingsDto,
} from './dto';
import {
  USER_ROLES,
  getEffectivePermissions,
  getRolePermissions,
} from 'src/lib/auth/roles.constants';
import {
  Business,
  BusinessContext,
  BusinessListItem,
  BusinessPlanSummary,
  BusinessWithUsers,
} from './interfaces';
import {
  getCoreFeatures,
  getDefaultFeatures,
  getAvailableFeatures,
  getFeatureBySlug,
  getFeatureTypeConfig,
  isValidFeature,
  getDependents,
  getDependencies,
  planSlugToTier,
  tierAtLeast,
  tierRank,
  FREE_PICK_SLUGS,
} from './config/feature-registry';
import {
  BUSINESS_SETTINGS_FIELD_SECTIONS,
  INDIAN_PINCODE_PATTERN,
  LABEL_SETTINGS_LIMITS,
  businessTimeZoneFor,
  DEFAULT_FINANCIAL_YEAR_START,
  RETENTION,
  defaultFinancialYearStart,
  defaultPricesIncludeTax,
  isWarehouse,
  resolveBusinessPalette,
  type BusinessSettingsField,
  type SettingsSection,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { initialOnboardingState } from 'src/modules/onboarding';
import { SubscriptionService } from 'src/modules/subscription';
import { loadEndingGrants, resolveEntitlement } from 'src/lib/billing';
import {
  AuditLogService,
  accessCacheKeys,
  bumpBusinessContextVersion,
  generateBusinessSlug,
  invalidateBusinessAccess,
  invalidateBusinessFeatureCache,
  loadCachedMembership,
  resolveBusinessMembership,
} from 'src/lib/common';

/** The business with `settings.palette` filled in (default `luna`). */
export function withPalette<T extends { settings: unknown }>(business: T): T {
  const settings = (business.settings ?? {}) as Record<string, unknown>;
  return {
    ...business,
    settings: {
      ...settings,
      palette: resolveBusinessPalette(settings.palette),
    },
  };
}

/** RX-08: a warehouse has no public order board (no guest surface). */
function assertNoWarehouseBoard(
  businessKind: string | null | undefined,
  display: { publicBoard?: unknown } | undefined,
): void {
  if (isWarehouse(businessKind) && display?.publicBoard === true) {
    throw new ConflictException({
      code: 'WAREHOUSE_NO_SALES',
      message: 'This business is a warehouse, so it has no public order board.',
    });
  }
}

@Injectable()
export class BusinessService {
  private readonly logger = new Logger(BusinessService.name);

  constructor(
    private prisma: PrismaService,
    private cloudinaryService: CloudinaryService,
    @Inject(forwardRef(() => SubscriptionService))
    private subscriptionService: SubscriptionService,
    private readonly auditLogService: AuditLogService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    // Relays `settings:changed` to other devices (BE-READ-03).
    @Optional() private readonly eventEmitter?: EventEmitter2,
    // LOC-1: a franchise member's currency decides whether its brand
    // catalog applies, so a currency change bumps its catalog revision.
    @Optional() private readonly catalog?: CatalogRepository,
  ) {}

  /**
   * LOC-1: the brand catalog is in a member outlet's effective catalog only
   * while their currencies match, so a member's currency change moves its
   * effective catalog: bump its catalog revision (price book, change feed,
   * menu caches) in the same transaction. Only the head is locked (never the
   * brand catalog row, which joins take before the business row).
   */
  private async bumpCatalogOnCurrencyChange(
    tx: Prisma.TransactionClient,
    before: { currency: string; franchiseId: string | null } | null,
    after: { id: string; currency: string; franchiseId: string | null },
  ): Promise<number | undefined> {
    if (!this.catalog || !before || !after.franchiseId) return undefined;
    if (before.currency === after.currency) return undefined;
    return this.catalog.bumpRevisionInTx(tx, after.id);
  }

  private emitCatalogBump(businessId: string, revision: number | undefined) {
    if (revision === undefined) return;
    emitCatalogChanged(
      this.eventEmitter,
      businessId,
      revision,
      CATALOG_CHANGE_SCOPES,
    );
  }

  /**
   * Creates a business, optionally as a location under a franchise.
   *
   * The franchise link is applied *inside* the same transaction rather than by
   * a follow-up update. The frontend previously created the business and then
   * called `addBusinessToFranchise`, which meant a failed attach left an
   * orphaned standalone business that only a toast told anyone about. Passing
   * the context here makes it atomic: either the location exists under the
   * franchise or it doesn't exist at all.
   */
  async create(
    dto: CreateBusinessDto,
    ownerId: string,
    franchiseContext?: {
      franchiseId: string;
      configSource?: string;
      /**
       * QA ONB-4: the brand's own prices-include-GST choice, read from its
       * existing outlets (`FranchiseService.createBusiness`), so a new outlet
       * prices the shared brand catalog like its siblings. Absent = the
       * type's default (`defaultPricesIncludeTax`).
       */
      pricesIncludeTax?: boolean;
      /**
       * RX-35: writes that must commit with the new outlet (the franchise
       * audit row), run last inside the create transaction.
       */
      inTx?: (
        tx: Prisma.TransactionClient,
        business: Business,
      ) => Promise<void>;
    },
  ): Promise<Business> {
    // RX-08: a warehouse belongs to the brand it supplies, so only the
    // franchise create path makes one.
    const businessKind = dto.businessKind ?? 'store';
    if (isWarehouse(businessKind) && !franchiseContext) {
      throw new BadRequestException({
        code: 'WAREHOUSE_NEEDS_FRANCHISE',
        message:
          'A warehouse is created from your franchise, so it belongs to the brand it supplies.',
      });
    }

    // No location limit (D6): every business pays for its own plan. The
    // abuse cap is the once-per-owner trial (startBusinessPlan below).
    const slug = await this.generateSlug(dto.name);

    // Upload logo to Cloudinary if it's base64 data. Upload failures propagate:
    // silently dropping the logo returned 200 while the image vanished, which
    // is indistinguishable from a rendering bug on the client.
    let logoUrl = dto.logo;
    if (logoUrl?.startsWith('data:')) {
      const uploadResult = await this.cloudinaryService.uploadImage(
        logoUrl,
        'business-logos',
      );
      logoUrl = uploadResult.url;
    }

    // FY boundaries and invoice numbers are read in this zone: an Indian
    // business sent the UTC default would start its financial year at 05:30
    // IST, so it gets Asia/Kolkata. Other countries keep what they sent.
    const timezone =
      businessTimeZoneFor(dto.settings.timezone, {
        country: dto.address.country,
        currency: dto.settings.currency,
      }) ?? dto.settings.timezone;
    // Invoices and credit notes number per financial year. In India that is
    // April to March, so an Indian business starts on April; stored here so
    // the series doesn't move if the address changes later. Everyone else
    // keeps today's default (the calendar year, not stored).
    const fyStart = defaultFinancialYearStart({
      country: dto.address.country,
      currency: dto.settings.currency,
    });
    // QA ONB-4: a retail shop sells at the printed MRP, which includes GST,
    // so a new retail business starts with tax-inclusive prices (the owner
    // confirms or changes it in setup's Payments step). Only new rows: an
    // existing business keeps whatever it stored. A brand outlet follows its
    // brand (one catalog, one price convention).
    const pricesIncludeTax =
      franchiseContext?.pricesIncludeTax ?? defaultPricesIncludeTax(dto.type);
    const initialTax = {
      ...(fyStart !== DEFAULT_FINANCIAL_YEAR_START
        ? { financialYearStart: fyStart }
        : {}),
      ...(pricesIncludeTax ? { pricesIncludeTax: true } : {}),
    };

    const business = await this.prisma.$transaction(async (tx) => {
      const defaultFeatures = getDefaultFeatures(
        dto.type || 'restaurant',
        businessKind,
      );
      const biz = await tx.business.create({
        data: {
          name: dto.name,
          slug,
          type: dto.type,
          businessKind,
          logo: logoUrl,
          description: dto.description,
          ownerId,
          enabledFeatures: defaultFeatures,
          // Setup starts server-side: essentials done, resume at features.
          onboardingState: initialOnboardingState(
            defaultFeatures,
          ) as Prisma.InputJsonValue,
          address: {
            street: dto.address.street,
            city: dto.address.city || '',
            state: dto.address.state || '',
            country: dto.address.country,
            postalCode: dto.address.postalCode || '',
            coordinates:
              dto.address.lat && dto.address.lng
                ? { lat: dto.address.lat, lng: dto.address.lng }
                : null,
          },
          contact: {
            email: dto.contact.email,
            phone: dto.contact.phone,
            website: dto.contact.website || null,
          },
          businessInfo: {
            type: dto.type,
            subType: dto.subType || null,
          },
          settings: {
            timezone,
            currency: dto.settings.currency,
            taxRate: dto.settings.taxRate || '0',
            ...(Object.keys(initialTax).length ? { tax: initialTax } : {}),
            // The DTO accepts these; before this they passed validation and were
            // then dropped here, so onboarding collected hours/payment methods
            // that never reached the row.
            ...(dto.settings.businessHours
              ? { businessHours: dto.settings.businessHours }
              : {}),
            ...(dto.settings.serviceCharge != null
              ? { serviceCharge: dto.settings.serviceCharge }
              : {}),
            ...(dto.settings.palette ? { palette: dto.settings.palette } : {}),
            ...(dto.settings.paymentMethods
              ? { paymentMethods: dto.settings.paymentMethods }
              : {}),
          },
          // Mirrored into real columns: analytics and cross-tenant aggregation
          // need to read these in a query, which a JSON blob can't support.
          // The blob above stays for backward compat -- the columns are the
          // source of truth. Keep the two in sync on every write path.
          currency: dto.settings.currency,
          timezone,
          status: 'active',
          // Atomic franchise link -- see the note on this method.
          ...(franchiseContext
            ? {
                franchiseId: franchiseContext.franchiseId,
                configSource: franchiseContext.configSource ?? 'hybrid',
                // LOC-1 (franchise-plan F2 subset): created by the HQ, so a
                // company outlet with manager access, joined now.
                franchiseRelation: 'company',
                hqAccess: 'manager',
                franchiseJoinedAt: new Date(),
              }
            : {}),
        },
      });

      // Creating a business cancels a pending account deletion (BE-12, Q69):
      // an owner can't be anonymised, and the wizard told them so.
      await tx.user.updateMany({
        where: { id: ownerId, deletionRequestedAt: { not: null } },
        data: { deletionRequestedAt: null },
      });

      // Create BusinessUser record with owner role
      await tx.businessUser.create({
        data: {
          businessId: biz.id,
          userId: ownerId,
          role: USER_ROLES.RESTAURANT_OWNER,
          status: 'active',
          permissions: getRolePermissions(USER_ROLES.RESTAURANT_OWNER),
        },
      });

      // The business's first plan row: the owner's one trial, or Free
      // (platform-admin brief §3.5, pa25).
      const plan = await this.subscriptionService.startBusinessPlan(tx, {
        businessId: biz.id,
        ownerId,
      });

      // Create audit log
      await tx.auditLog.create({
        data: {
          businessId: biz.id,
          userId: ownerId,
          action: 'business.create',
          resource: 'business',
          resourceId: biz.id,
          details: {
            businessName: biz.name,
            businessType: biz.type,
            ...(isWarehouse(businessKind) && { businessKind }),
            plan: plan.kind,
            ...(franchiseContext
              ? { franchiseId: franchiseContext.franchiseId }
              : {}),
          },
        },
      });

      // Seed default expense categories
      const defaultCategories = [
        {
          name: 'Rent & Lease',
          color: '#ef4444',
          description: 'Rent, lease payments, and property costs',
        },
        {
          name: 'Utilities',
          color: '#f97316',
          description: 'Electricity, water, gas, internet, phone',
        },
        {
          name: 'Supplies',
          color: '#22c55e',
          description: 'Office and operational supplies',
        },
        {
          name: 'Salaries & Wages',
          color: '#6366f1',
          description: 'Employee salaries, wages, and benefits',
        },
        {
          name: 'Food & Ingredients',
          color: '#eab308',
          description: 'Raw materials and ingredients',
        },
        {
          name: 'Maintenance',
          color: '#06b6d4',
          description: 'Equipment repair and maintenance',
        },
        {
          name: 'Marketing',
          color: '#a855f7',
          description: 'Advertising, promotions, and marketing',
        },
        {
          name: 'Transport',
          color: '#64748b',
          description: 'Delivery, fuel, and transportation costs',
        },
        {
          name: 'Taxes & Licenses',
          color: '#ec4899',
          description: 'Government taxes, permits, and licenses',
        },
        {
          name: 'Miscellaneous',
          color: '#14b8a6',
          description: 'Other uncategorized expenses',
        },
      ];

      await tx.expenseCategory.createMany({
        data: defaultCategories.map((cat) => ({
          businessId: biz.id,
          ...cat,
        })),
      });

      await franchiseContext?.inTx?.(tx, biz);

      return biz;
    });

    this.logger.log(
      `Business created: ${business.name} (${business.id}) by user ${ownerId}`,
    );
    await this.cacheManager.del(accessCacheKeys.userBusinesses(ownerId));
    // After commit: business-level usage statistics (PostHog plan §1.7).
    emitUsageEvent(
      this.eventEmitter,
      BUSINESS_CREATED_EVENT,
      new BusinessCreatedEvent(business.id, business.type),
    );
    return business;
  }

  async findById(id: string): Promise<Business | null> {
    return this.prisma.business.findUnique({
      where: { id },
    });
  }

  async findByIdOrFail(id: string): Promise<Business> {
    const business = await this.findById(id);
    if (!business) {
      throw new NotFoundException(`Business with ID ${id} not found`);
    }
    return business;
  }

  async findBySlug(slug: string): Promise<Business | null> {
    return this.prisma.business.findUnique({
      where: { slug },
    });
  }

  async findByOwnerId(ownerId: string): Promise<Business[]> {
    return this.prisma.business.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Every business the user can open, each with the caller's effective role.
   *
   * Candidates are the user's active direct memberships plus every location of
   * the franchises they belong to; each one is then resolved through the same
   * cached resolver `BusinessAccessGuard` uses, so the role shown in the
   * switcher is the role the API will enforce (BE-34), and a business the guard
   * would refuse (a location of a suspended franchise reached only through the
   * franchise, or one a franchise viewer reaches only through the franchise —
   * those get no location access) is not listed.
   */
  async getUserBusinesses(userId: string): Promise<BusinessListItem[]> {
    const cacheKey = accessCacheKeys.userBusinesses(userId);
    const cached = await this.cacheManager.get<BusinessListItem[]>(cacheKey);
    if (cached) return cached;

    // Get directly assigned businesses
    const businessUsers = await this.prisma.businessUser.findMany({
      where: {
        userId,
        status: 'active',
      },
      include: {
        business: true,
      },
      orderBy: { joinedAt: 'desc' },
    });

    const candidates = businessUsers
      .map((bu) => bu.business)
      .filter((b) => b.status !== 'deleted');
    const directIds = new Set(candidates.map((b) => b.id));

    // Get businesses from franchise membership
    const franchiseUsers = await this.prisma.franchiseUser.findMany({
      where: { userId, status: 'active' },
      select: { franchiseId: true },
    });

    if (franchiseUsers.length > 0) {
      const franchiseIds = franchiseUsers.map((fu) => fu.franchiseId);
      const franchiseBusinesses = await this.prisma.business.findMany({
        where: {
          franchiseId: { in: franchiseIds },
          status: { not: 'deleted' },
          id: { notIn: Array.from(directIds) },
        },
        orderBy: { createdAt: 'desc' },
      });
      candidates.push(...franchiseBusinesses);
    }

    const resolved = await Promise.all(
      candidates.map(async (business) => {
        const membership = await loadCachedMembership(
          this.cacheManager,
          this.prisma,
          userId,
          business.id,
        );
        return membership
          ? {
              ...withPalette(business),
              role: membership.role,
              franchiseAccess: membership.franchiseAccess === true,
            }
          : null;
      }),
    );
    const all = resolved.filter((b): b is BusinessListItem => b !== null);

    await this.cacheManager.set(cacheKey, all, 300_000);
    return all;
  }

  async update(
    id: string,
    dto: UpdateBusinessDto,
    userId: string,
  ): Promise<Business> {
    const existing = await this.findByIdOrFail(id);
    const oldType = existing.type;

    const updateData: Record<string, unknown> = {};

    if (dto.name) updateData.name = dto.name;
    if (dto.type) updateData.type = dto.type;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.logo) {
      if (dto.logo.startsWith('data:')) {
        const uploadResult = await this.cloudinaryService.uploadImage(
          dto.logo,
          'business-logos',
        );
        updateData.logo = uploadResult.url;
      } else {
        updateData.logo = dto.logo;
      }
    }
    // `status` is deliberately absent: it is platform-admin state (suspension,
    // deletion) and is rejected by UpdateBusinessDto (IDT-03).

    if (dto.address) {
      // India-only launch (Q71): an Indian address carries a 6-digit pincode.
      if (
        dto.address.country?.toUpperCase() === 'IN' &&
        dto.address.postalCode &&
        !INDIAN_PINCODE_PATTERN.test(dto.address.postalCode)
      ) {
        throw new BadRequestException(
          'Enter a 6-digit pincode (for example 400001).',
        );
      }
      updateData.address = {
        street: dto.address.street,
        city: dto.address.city || '',
        state: dto.address.state || '',
        country: dto.address.country,
        postalCode: dto.address.postalCode || '',
        coordinates:
          dto.address.lat && dto.address.lng
            ? { lat: dto.address.lat, lng: dto.address.lng }
            : null,
      };
    }

    if (dto.contact) {
      updateData.contact = {
        email: dto.contact.email,
        phone: dto.contact.phone,
        website: dto.contact.website || null,
      };
    }

    // Identity = what the General › Identity form edits. A type change or a
    // nested settings write from older callers isn't identity.
    const touchesIdentity =
      dto.name !== undefined ||
      dto.description !== undefined ||
      dto.address !== undefined ||
      dto.contact !== undefined;
    if (dto.expectedVersion !== undefined && !touchesIdentity) {
      throw new BadRequestException(
        'expectedVersion applies to identity fields (name, description, address, contact).',
      );
    }

    // A nested `settings` write gets the same checks and version bumps as
    // `PATCH …/settings` (BE-SET-06), without a version check of its own.
    const nestedSections = dto.settings
      ? prepareSettingsChanges(
          dto.settings as unknown as Record<string, unknown>,
        )
      : [];

    let catalogRevision: number | undefined;
    const business = await this.prisma.$transaction(async (tx) => {
      // Always under the row lock: identity is versioned in the settings
      // blob (BE-SET-02), and a nested settings write merges into the blob
      // as committed, so a parallel save of another section isn't lost.
      let currentSettings = await readSettingsForUpdate(tx, id);
      const before = dto.settings
        ? await tx.business.findUnique({
            where: { id },
            select: { currency: true, franchiseId: true, businessKind: true },
          })
        : null;
      assertNoWarehouseBoard(
        before?.businessKind,
        (dto.settings as { display?: { publicBoard?: unknown } } | undefined)
          ?.display,
      );
      if (touchesIdentity) {
        assertSettingsVersion(currentSettings, 'identity', dto.expectedVersion);
        currentSettings = bumpSettingsVersions(currentSettings, ['identity']);
        updateData.settings = currentSettings;
      }

      if (dto.settings) {
        const mergedSettings = bumpSettingsVersions(
          {
            ...currentSettings,
            ...dto.settings,
            taxRate: dto.settings.taxRate || currentSettings.taxRate || '0',
          },
          nestedSections,
        );
        updateData.settings = mergedSettings;

        // Mirror onto the real columns. Read from the MERGED result, not
        // `dto.settings` -- a partial update that omits currency must leave
        // the column alone rather than overwrite it with undefined.
        if (typeof mergedSettings.currency === 'string') {
          updateData.currency = mergedSettings.currency;
        }
        if (typeof mergedSettings.timezone === 'string') {
          updateData.timezone = mergedSettings.timezone;
        }
      }

      const row = await tx.business.update({
        where: { id },
        data: updateData,
      });
      catalogRevision = await this.bumpCatalogOnCurrencyChange(tx, before, row);
      return row;
    });
    this.emitCatalogBump(id, catalogRevision);

    // Re-validate features when business type changes
    if (dto.type && dto.type !== oldType) {
      await this.revalidateFeaturesForType(id, dto.type);
      // The guard enforces `biz-features`; without this the old type's
      // feature set stayed enforced for up to five minutes (IDT-28).
      await this.invalidateFeatureCache(id);
    }

    await this.auditLogService.create(
      id,
      userId,
      'business.update',
      'business',
      id,
      {
        updatedFields: Object.keys(dto),
      },
    );

    emitSettingsChanged(this.eventEmitter, id, business.settings, [
      ...(touchesIdentity ? ['identity'] : []),
      ...nestedSections,
    ]);
    await this.invalidateBusinessCaches(business.slug);
    // Name/type/logo appear in every member's switcher list.
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    return business;
  }

  async updateSettings(
    id: string,
    dto: UpdateBusinessSettingsDto,
    userId: string,
  ): Promise<Business> {
    const { expectedVersions, ...changes } = dto;
    const sections = prepareSettingsChanges(changes);

    // Merge under the business row lock (business-settings.util).
    let catalogRevision: number | undefined;
    const updated = await this.prisma.$transaction(async (tx) => {
      const currentSettings = await readSettingsForUpdate(tx, id);
      const before = await tx.business.findUnique({
        where: { id },
        select: { currency: true, franchiseId: true, businessKind: true },
      });
      assertNoWarehouseBoard(before?.businessKind, changes.display);
      for (const section of new Set(sections)) {
        assertSettingsVersion(
          currentSettings,
          section,
          (
            expectedVersions as Record<string, number | undefined> | undefined
          )?.[section],
        );
      }

      const merged: Record<string, unknown> = {
        ...currentSettings,
        ...changes,
      };
      // `display` is merged key by key: a save of the switch alone must not
      // reset the ready window (BE-PUB-01).
      if (changes.display !== undefined) {
        const before = (currentSettings as Record<string, unknown>).display;
        merged.display = {
          ...(before && typeof before === 'object' ? before : {}),
          ...Object.fromEntries(
            Object.entries(changes.display).filter(([, v]) => v !== undefined),
          ),
        };
      }
      // RX-14: `labels` too; the size chart is replaced whole.
      if (changes.labels !== undefined) {
        const before = (currentSettings as Record<string, unknown>).labels;
        merged.labels = {
          ...(before && typeof before === 'object' ? before : {}),
          ...Object.fromEntries(
            Object.entries(changes.labels).filter(([, v]) => v !== undefined),
          ),
        };
      }
      // `privacy` too: clearing the phone must not drop the email.
      if (changes.privacy !== undefined) {
        const before = (currentSettings as Record<string, unknown>).privacy;
        merged.privacy = {
          ...(before && typeof before === 'object' ? before : {}),
          ...Object.fromEntries(
            Object.entries(changes.privacy).filter(([, v]) => v !== undefined),
          ),
        };
      }
      const updatedSettings = bumpSettingsVersions(merged, sections);

      // This endpoint can change currency/timezone without going through
      // `update()`, so it needs the same column mirroring or the columns
      // drift silently away from the blob.
      const row = await tx.business.update({
        where: { id },
        data: {
          settings: updatedSettings,
          ...(typeof updatedSettings.currency === 'string'
            ? { currency: updatedSettings.currency }
            : {}),
          ...(typeof updatedSettings.timezone === 'string'
            ? { timezone: updatedSettings.timezone }
            : {}),
        },
      });
      catalogRevision = await this.bumpCatalogOnCurrencyChange(tx, before, row);
      return row;
    });
    this.emitCatalogBump(id, catalogRevision);

    await this.auditLogService.create(
      id,
      userId,
      'business.update_settings',
      'business',
      id,
      { updatedFields: Object.keys(changes) },
    );

    emitSettingsChanged(this.eventEmitter, id, updated.settings, sections);
    await this.invalidateBusinessCaches(updated.slug);
    return updated;
  }

  async updateLogo(
    id: string,
    imageData: string,
    userId: string,
  ): Promise<Business> {
    await this.findByIdOrFail(id);

    // Reject blob URLs - they are browser-only and cannot be processed server-side
    if (imageData.startsWith('blob:')) {
      throw new BadRequestException(
        'Blob URLs are not supported. Please upload the image as base64 data.',
      );
    }

    // An empty string is an explicit "remove the logo".
    let logoUrl: string | null = imageData === '' ? null : imageData;

    // If it's base64 data, upload to Cloudinary
    if (imageData.startsWith('data:')) {
      const uploadResult = await this.cloudinaryService.uploadImage(
        imageData,
        'business-logos',
      );
      logoUrl = uploadResult.url;
    }

    const business = await this.prisma.business.update({
      where: { id },
      data: { logo: logoUrl },
    });

    await this.auditLogService.create(
      id,
      userId,
      'business.update_logo',
      'business',
      id,
      { removed: logoUrl === null },
    );

    // Same invalidation the generic update path does -- without it the storefront
    // and switcher keep serving the previous logo from cache.
    await this.invalidateBusinessCaches(business.slug);
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);

    return business;
  }

  /**
   * Close a business (compliance PR-3). Sets `status = 'deleted'`, which every
   * guard and list already refuses, and starts the closing period
   * (`RETENTION.businessClosingDays`): until `closingPurgeAfter` the owner can
   * export (`@AllowClosingBusiness` routes) and cancel (`cancelClosing`);
   * after it the offboarding sweep erases guest PII and staff names. Calling
   * it again while closing keeps the original dates.
   */
  async delete(
    id: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ closingPurgeAfter: Date }> {
    const current = await this.findByIdOrFail(id);
    const existing = current as unknown as {
      status: string;
      closingPurgeAfter: Date | null;
      piiErasedAt: Date | null;
    };
    if (existing.status === 'deleted' && existing.closingPurgeAfter) {
      return { closingPurgeAfter: existing.closingPurgeAfter };
    }
    const closingPurgeAfter = new Date(
      now.getTime() + RETENTION.businessClosingDays * 86_400_000,
    );

    await this.prisma.business.update({
      where: { id },
      data: {
        status: 'deleted',
        closingRequestedAt: now,
        closingRequestedBy: userId,
        closingSource: 'owner',
        closingPurgeAfter,
      },
    });
    // RX-35: a pending ownership transfer dies with the closure (a restore
    // doesn't bring the old code back).
    await this.prisma.franchiseInvite.updateMany({
      where: { businessId: id, kind: 'transfer', status: 'pending' },
      data: { status: 'revoked' },
    });

    await this.auditLogService.create(
      id,
      userId,
      'business.delete',
      'business',
      id,
      { closingDays: RETENTION.businessClosingDays },
    );

    this.logger.log(`Business ${id} closing, requested by user ${userId}`);
    // Every member's access entry, switcher list and context — not only the
    // caller's — plus the guard's status entry, so the next request from any
    // member is refused with BUSINESS_DELETED rather than served from cache.
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    await this.cacheManager.del(accessCacheKeys.userBusinesses(userId));
    return { closingPurgeAfter };
  }

  /**
   * Cancel a closure the owner started, inside the closing period
   * (compliance PR-3). A closure an admin started is resolved by an admin;
   * once guest data is erased nothing can be restored.
   */
  async cancelClosing(
    id: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const row = await this.prisma.business.findUnique({
      where: { id },
      select: {
        status: true,
        closingSource: true,
        closingPurgeAfter: true,
        piiErasedAt: true,
      },
    });
    if (!row) throw new NotFoundException('Business not found');
    if (row.status !== 'deleted' || !row.closingPurgeAfter) {
      throw new ConflictException({
        code: 'BUSINESS_NOT_CLOSING',
        message: 'This business is not being closed.',
      });
    }
    if (row.piiErasedAt || row.closingPurgeAfter.getTime() <= now.getTime()) {
      throw new ConflictException({
        code: 'BUSINESS_CLOSING_ENDED',
        message:
          'The closing period has ended and the business can no longer be restored.',
      });
    }
    if (row.closingSource !== 'owner') {
      throw new ForbiddenException({
        code: 'BUSINESS_CLOSED_BY_ADMIN',
        message:
          'This business was closed by support. Contact support to restore it.',
      });
    }
    // Conditional, so a restore can't land on top of an offboarding erase
    // that started after the checks above (the sweep holds the row lock).
    const restored = await this.prisma.business.updateMany({
      where: {
        id,
        status: 'deleted',
        piiErasedAt: null,
        closingSource: 'owner',
        closingPurgeAfter: { gt: now },
      },
      data: {
        status: 'active',
        closingRequestedAt: null,
        closingRequestedBy: null,
        closingSource: null,
        closingPurgeAfter: null,
      },
    });
    if (restored.count === 0) {
      throw new ConflictException({
        code: 'BUSINESS_CLOSING_ENDED',
        message:
          'The closing period has ended and the business can no longer be restored.',
      });
    }
    await this.auditLogService.create(
      id,
      userId,
      'business.closing_cancelled',
      'business',
      id,
      {},
    );
    await invalidateBusinessAccess(this.cacheManager, this.prisma, id);
    await this.cacheManager.del(accessCacheKeys.userBusinesses(userId));
  }

  /**
   * Get a business by ID along with the user's role in one query.
   * Returns null if business not found or user has no access.
   */
  async findByIdWithAccess(
    userId: string,
    businessId: string,
  ): Promise<{ business: Business; role: string } | null> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business) return null;

    const role = await this.roleIn(userId, business.id);
    return role ? { business, role } : null;
  }

  /**
   * Get a business by slug along with the user's role in one query.
   * Returns null if business not found or user has no access.
   */
  async findBySlugWithAccess(
    userId: string,
    slug: string,
  ): Promise<{ business: Business; role: string } | null> {
    const business = await this.prisma.business.findUnique({
      where: { slug },
    });
    if (!business) return null;

    const role = await this.roleIn(userId, business.id);
    return role ? { business, role } : null;
  }

  /**
   * Get business context: business data + the caller's role and effective
   * permissions + owner subscription in one flow.
   *
   * The business and owner subscription are cached per user and slug under a
   * generation that feature toggles and status changes bump. The caller's
   * membership is resolved on every call through the guard's own cached
   * resolver, which every membership change invalidates, so a demotion or a
   * permission revocation shows up here as soon as the API enforces it.
   *
   * Returns null when the slug matches no business or the caller has no
   * access; the controller answers both the same way.
   */
  async getBusinessContext(
    userId: string,
    slug: string,
  ): Promise<BusinessContext | null> {
    // The generation is part of the key, so bumping it strands every user's
    // entry at once — see `invalidateBusinessCaches`. Without it a feature
    // toggle stayed invisible to this cache for its whole 5-minute TTL, and
    // `enabledFeatures` rides along in this payload.
    const version = await this.contextCacheVersion(slug);
    // `b2`: the payload carries `billing` (per-business plan), not `subscription`.
    // `b3`: `billing` carries the feature grants (pricing v3 §2.2).
    // `b4`: `billing` carries `endingGrants` (pricing v3 P3 notice).
    const cacheKey = `biz-ctx:b4:${userId}:${slug}:v${version}`;
    let base = await this.cacheManager.get<{
      business: Business;
      billing: BusinessPlanSummary;
    }>(cacheKey);

    if (!base) {
      const business = await this.prisma.business.findUnique({
        where: { slug },
      });
      if (!business) return null;

      // This business's plan (per business, brief §3.1). The context
      // generation is bumped by every billing change (invalidateBusinessBilling).
      const now = new Date();
      const entitlement = await resolveEntitlement(
        this.prisma,
        business.id,
        now,
      );
      // Pricing v3 P3: the grandfather / comp grants that end, for the
      // owner's notice (one more read, only when the business has grants).
      const endingGrants = entitlement.grants.length
        ? await loadEndingGrants(this.prisma, business.id, now)
        : [];
      const billing: BusinessPlanSummary = {
        planSlug: entitlement.plan.slug,
        planName: entitlement.plan.displayName,
        tier: entitlement.tier,
        entitled: entitlement.entitled,
        status: entitlement.status,
        source: entitlement.source,
        currentPeriodEnd: entitlement.periodEnd,
        cancelAtPeriodEnd: entitlement.cancelAtPeriodEnd,
        trialEndsAt: entitlement.trialEndsAt,
        compUntil: entitlement.compUntil,
        pastDueEndsAt: entitlement.pastDueEndsAt,
        pendingPlanName: entitlement.pendingPlan?.displayName ?? null,
        pendingPlanEffectiveAt: entitlement.pendingPlanEffectiveAt,
        grants: entitlement.grants,
        grantedTier: entitlement.grantedTier,
        grantsValidUntil: entitlement.grantsValidUntil,
        endingGrants,
        graceExpiresAt:
          business.featureGraceExpiresAt &&
          business.featureGraceExpiresAt > new Date()
            ? business.featureGraceExpiresAt
            : null,
      };
      base = { business, billing };
    }

    const membership = await loadCachedMembership(
      this.cacheManager,
      this.prisma,
      userId,
      base.business.id,
    );
    if (!membership) return null;

    await this.cacheManager.set(
      cacheKey,
      base,
      BusinessService.CONTEXT_CACHE_TTL_MS,
    );
    return {
      business: withPalette(base.business),
      billing: base.billing,
      role: membership.role,
      effectivePermissions: getEffectivePermissions(
        membership.role,
        membership.permissions,
      ),
      franchiseAccess: membership.franchiseAccess === true,
    };
  }

  async checkUserAccess(userId: string, businessId: string): Promise<boolean> {
    return !!(await resolveBusinessMembership(this.prisma, userId, businessId));
  }

  async getUserRole(
    userId: string,
    businessId: string,
  ): Promise<string | null> {
    const membership = await resolveBusinessMembership(
      this.prisma,
      userId,
      businessId,
    );
    return membership?.role ?? null;
  }

  /**
   * The caller's role in a business, by the same resolver the guard uses —
   * so `/business/:id`, slug and context routes agree with every
   * `business/:businessId/*` route on banned users, franchise mapping and
   * status, and direct-vs-franchise ranking (IDT-13, H2, M1, L6).
   */
  private async roleIn(
    userId: string,
    businessId: string,
  ): Promise<string | null> {
    const membership = await resolveBusinessMembership(
      this.prisma,
      userId,
      businessId,
    );
    return membership?.role ?? null;
  }

  /**
   * Context entries live 5 minutes. Their generation marker lives 24 h
   * (`CONTEXT_VERSION_TTL_MS` in access-cache.util): if the marker expired
   * first the counter would restart at 0 and re-mint a key some still-live
   * entry already holds, resurrecting exactly the stale data it retires.
   */
  private static readonly CONTEXT_CACHE_TTL_MS = 300_000; // 5m

  /** Generation marker for one business's user-scoped context caches. */
  private contextVersionKey(slug: string): string {
    return accessCacheKeys.contextVersion(slug);
  }

  private async contextCacheVersion(slug: string): Promise<number> {
    try {
      return (
        (await this.cacheManager.get<number>(this.contextVersionKey(slug))) ?? 0
      );
    } catch {
      // A cache read failure must not take the request down; version 0 just
      // means the key is unversioned, which is correct on a cold store.
      return 0;
    }
  }

  /**
   * Retire every user's cached context for a business.
   *
   * `getBusinessContext` caches under `biz-ctx:<userId>:<slug>`, one entry per
   * user, and most cache stores offer no pattern deletion — so this bumps a
   * generation counter that the cache key embeds instead. Every existing entry
   * is instantly unreachable and expires on its own TTL. O(1), store-agnostic,
   * and it needs no register of which users were cached.
   *
   * **This used to do nothing but log**, on the reasoning that "business data
   * changes are rare enough that 5min staleness is acceptable". Feature toggles
   * are the case that breaks: `enabledFeatures` reaches the frontend through
   * this cache, and the `[slug]` layout redirects away from any route whose
   * feature is missing from it. So enabling a feature and navigating to it
   * bounced back to the dashboard with `?feature_disabled=…` for up to five
   * minutes — and a hard reload did not help, because the staleness was here
   * and not in the browser.
   */
  private async invalidateBusinessCaches(slug: string): Promise<void> {
    await bumpBusinessContextVersion(this.cacheManager, slug);
  }

  /**
   * Bust the per-business feature cache (`biz-features:<id>`) read by
   * BusinessAccessGuard, so a feature toggle is enforced on the very next
   * request instead of waiting for the 5-min TTL.
   */
  private async invalidateFeatureCache(businessId: string): Promise<void> {
    await invalidateBusinessFeatureCache(this.cacheManager, businessId);
  }

  /** A free, non-reserved slug from the name (`generateBusinessSlug`). */
  private generateSlug(name: string): Promise<string> {
    return generateBusinessSlug(this.prisma, name);
  }

  /** The business's own plan tier (the one resolver, BE-PA-11). */
  private async getBusinessTier(businessId: string) {
    const entitlement = await resolveEntitlement(this.prisma, businessId);
    return {
      planSlug: entitlement.plan.slug,
      tier: entitlement.tier as string,
      // Pricing v3 §2.2: feature grants (a tier grant is already in `tier`).
      grants: entitlement.grants,
    };
  }

  async getFeatures(businessId: string) {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId },
      select: {
        enabledFeatures: true,
        type: true,
        businessKind: true,
        featureGraceExpiresAt: true,
      },
    });

    if (!business) throw new NotFoundException('Business not found');

    const { planSlug, tier, grants } = await this.getBusinessTier(businessId);
    const typeConfig = getFeatureTypeConfig(
      business.type,
      business.businessKind,
    );
    const coreFeatures = typeConfig.coreFeatures;
    const availableFeatures = getAvailableFeatures(
      tier,
      business.type,
      grants,
      business.businessKind,
    );
    // Slots are the Free plan's module picks (plans v2): only `freePick`
    // features count, and only on FREE. Paid plans have no slot limit.
    const free = tierRank(tier) === 0;
    const extraSlots = free ? typeConfig.freeExtraSlots : 999;
    const enabledExtras = business.enabledFeatures.filter((f) =>
      free ? FREE_PICK_SLUGS.includes(f) : !coreFeatures.includes(f),
    );

    const graceActive = business.featureGraceExpiresAt
      ? business.featureGraceExpiresAt > new Date()
      : false;

    return {
      enabledFeatures: business.enabledFeatures,
      coreFeatures,
      graceExpiresAt: business.featureGraceExpiresAt?.toISOString() || null,
      graceActive,
      availableFeatures: availableFeatures.map((f) => ({
        slug: f.slug,
        label: f.labels[business.type] || f.labels.default,
        description: f.description,
        icon: f.icon,
        minimumTier: f.minimumTier,
        freePick: !!f.freePick && free,
        dependsOn: f.dependsOn || [],
        isCore: coreFeatures.includes(f.slug),
        isEnabled: business.enabledFeatures.includes(f.slug),
      })),
      extraSlots,
      extraSlotsUsed: enabledExtras.length,
      extraSlotsRemaining: Math.max(0, extraSlots - enabledExtras.length),
      tier,
      // Pricing v3 §2.2: feature grants (a tier grant is already in `tier`).
      grants,
      businessType: business.type,
    };
  }

  /**
   * Feature toggles (PRD 16 §5.13, BE-SET-07). Each runs as one transaction
   * on the locked business row: two owners toggling at once used to read the
   * same `enabledFeatures`, and the second write dropped the first change.
   * Every change is audit-logged, and every refusal carries a code.
   */
  async enableFeature(businessId: string, userId: string, featureSlug: string) {
    const { tier, grants } = await this.getBusinessTier(businessId);
    const result = await this.prisma.$transaction(async (tx) => {
      const business = await this.lockFeatureRow(tx, businessId);
      const toEnable = this.planEnable(business, featureSlug, tier, grants);
      const enabledFeatures = [...business.enabledFeatures, ...toEnable];
      await tx.business.update({
        where: { id: businessId },
        data: { enabledFeatures },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'business.feature_enabled',
          resource: 'business',
          resourceId: businessId,
          details: { feature: featureSlug, enabled: toEnable },
        },
      });
      return { business, enabledFeatures, toEnable };
    });

    await this.afterFeatureChange(businessId, result.business.slug);
    const label = this.featureLabel(featureSlug, result.business.type);
    return {
      message: `Feature "${label}" enabled`,
      enabledFeatures: result.enabledFeatures,
      enabled: result.toEnable,
      disabled: [] as string[],
    };
  }

  async disableFeature(
    businessId: string,
    userId: string,
    featureSlug: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const business = await this.lockFeatureRow(tx, businessId);
      const toDisable = this.planDisable(business, featureSlug);
      const enabledFeatures = business.enabledFeatures.filter(
        (f) => !toDisable.includes(f),
      );
      await tx.business.update({
        where: { id: businessId },
        data: { enabledFeatures },
      });
      if (toDisable.includes('campaigns')) {
        await pauseCampaignsForFeatureOff(tx, businessId);
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'business.feature_disabled',
          resource: 'business',
          resourceId: businessId,
          details: { feature: featureSlug, disabled: toDisable },
        },
      });
      return { business, enabledFeatures, toDisable };
    });

    await this.afterFeatureChange(businessId, result.business.slug);
    const label = this.featureLabel(featureSlug, result.business.type);
    return {
      message: `Feature "${label}" disabled`,
      enabledFeatures: result.enabledFeatures,
      enabled: [] as string[],
      disabled: result.toDisable,
    };
  }

  /**
   * Swap one extra feature for another in one transaction (BE-25): turn
   * `disable` off (with its dependents), then `enable` on (with its
   * dependencies) counting the freed slots. Either both happen or neither
   * does, so a full FREE plan never loses a feature to a failed enable.
   */
  async swapFeatures(
    businessId: string,
    userId: string,
    disableSlug: string,
    enableSlug: string,
  ) {
    if (disableSlug === enableSlug) {
      throw new BadRequestException({
        code: 'FEATURE_SWAP_INVALID',
        message: 'Choose two different features to swap.',
        details: { reason: 'same_feature' },
      });
    }
    const { tier, grants } = await this.getBusinessTier(businessId);
    const result = await this.prisma.$transaction(async (tx) => {
      const business = await this.lockFeatureRow(tx, businessId);
      const core = getFeatureTypeConfig(
        business.type,
        business.businessKind,
      ).coreFeatures;
      if (core.includes(disableSlug) || core.includes(enableSlug)) {
        throw new BadRequestException({
          code: 'FEATURE_SWAP_INVALID',
          message: 'Core features are always on; only extras can be swapped.',
          details: { reason: 'core_feature' },
        });
      }
      const toDisable = this.planDisable(business, disableSlug);
      if (getDependencies(enableSlug).some((d) => toDisable.includes(d))) {
        throw new BadRequestException({
          code: 'FEATURE_SWAP_INVALID',
          message: `"${this.featureLabel(enableSlug, business.type)}" needs a feature this swap turns off.`,
          details: { reason: 'dependency_removed' },
        });
      }
      const remaining = business.enabledFeatures.filter(
        (f) => !toDisable.includes(f),
      );
      const toEnable = this.planEnable(
        { ...business, enabledFeatures: remaining },
        enableSlug,
        tier,
        grants,
      );
      const enabledFeatures = [...remaining, ...toEnable];
      await tx.business.update({
        where: { id: businessId },
        data: { enabledFeatures },
      });
      if (toDisable.includes('campaigns')) {
        await pauseCampaignsForFeatureOff(tx, businessId);
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'business.feature_swapped',
          resource: 'business',
          resourceId: businessId,
          details: { disabled: toDisable, enabled: toEnable },
        },
      });
      return { business, enabledFeatures, toDisable, toEnable };
    });

    await this.afterFeatureChange(businessId, result.business.slug);
    const type = result.business.type;
    return {
      message: `Swapped "${this.featureLabel(disableSlug, type)}" for "${this.featureLabel(enableSlug, type)}"`,
      enabledFeatures: result.enabledFeatures,
      enabled: result.toEnable,
      disabled: result.toDisable,
    };
  }

  /** Lock the business row and read its feature state. */
  private async lockFeatureRow(
    tx: Prisma.TransactionClient,
    businessId: string,
  ): Promise<{
    enabledFeatures: string[];
    type: string;
    businessKind: string;
    slug: string;
  }> {
    await tx.$queryRawUnsafe(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      businessId,
    );
    const business = await tx.business.findUnique({
      where: { id: businessId },
      // `slug` is for the context-cache bust: that cache is keyed by slug.
      select: {
        enabledFeatures: true,
        type: true,
        businessKind: true,
        slug: true,
      },
    });
    if (!business) throw new NotFoundException('Business not found');
    return business;
  }

  /** What enabling `featureSlug` turns on (it and its missing dependencies); throws a coded refusal. */
  private planEnable(
    business: {
      enabledFeatures: string[];
      type: string;
      businessKind?: string;
    },
    featureSlug: string,
    tier: string,
    grants: readonly string[] = [],
  ): string[] {
    if (!isValidFeature(featureSlug)) {
      throw new BadRequestException({
        code: 'FEATURE_UNKNOWN',
        message: `Unknown feature: ${featureSlug}`,
      });
    }
    const typeConfig = getFeatureTypeConfig(
      business.type,
      business.businessKind,
    );
    const allTypeFeatures = [
      ...typeConfig.coreFeatures,
      ...typeConfig.availableFeatures,
    ];
    // An unbuilt feature (`backed: false`, e.g. the RX-01 retail-ERP slugs
    // before their lane ships) can't be switched on: nothing answers it yet.
    if (
      !allTypeFeatures.includes(featureSlug) ||
      getFeatureBySlug(featureSlug)?.backed === false
    ) {
      throw new BadRequestException({
        code: 'FEATURE_UNAVAILABLE_FOR_TYPE',
        message: `Feature "${featureSlug}" is not available for ${business.type} businesses`,
        details: { feature: featureSlug, businessType: business.type },
      });
    }
    if (business.enabledFeatures.includes(featureSlug)) {
      throw new BadRequestException({
        code: 'FEATURE_ALREADY_ENABLED',
        message: `Feature "${featureSlug}" is already enabled`,
      });
    }

    const toEnable = [featureSlug];
    for (const dep of getDependencies(featureSlug)) {
      if (!business.enabledFeatures.includes(dep)) toEnable.push(dep);
    }
    // A dependency can need a higher plan than the feature itself. On FREE a
    // pick is allowed by tier; the pick count is checked below.
    const free = tierRank(tier) === 0;
    for (const slug of toEnable) {
      const f = getFeatureBySlug(slug);
      if (
        !tierAtLeast(tier, f.minimumTier) &&
        !(free && f.freePick) &&
        !grants.includes(slug)
      ) {
        throw new ForbiddenException({
          code: 'PLAN_FEATURE_REQUIRED',
          message: `Feature "${f.labels.default}" requires ${f.minimumTier} plan`,
          details: { feature: slug, minimumTier: f.minimumTier },
        });
      }
    }

    // Free picks (plans v2): on FREE at most `freeExtraSlots` (2) of the
    // `freePick` modules. Free-tier extras (tables, menu, team) and every
    // paid plan are unlimited.
    if (!free) return toEnable;
    const isPick = (f: string) => FREE_PICK_SLUGS.includes(f);
    const enabledExtras = business.enabledFeatures.filter(isPick);
    const newExtras = toEnable.filter(isPick);
    const extraSlots = typeConfig.freeExtraSlots;
    if (enabledExtras.length + newExtras.length > extraSlots) {
      throw new ForbiddenException({
        code: 'FEATURE_SLOTS_EXHAUSTED',
        message: `The Free plan includes ${extraSlots} of coupons, reservations and expenses. Switch one off, or upgrade to Starter for all three.`,
        details: {
          needed: enabledExtras.length + newExtras.length,
          available: extraSlots,
        },
      });
    }
    return toEnable;
  }

  /** What disabling `featureSlug` turns off (it and its enabled dependents); throws a coded refusal. */
  private planDisable(
    business: {
      enabledFeatures: string[];
      type: string;
      businessKind?: string;
    },
    featureSlug: string,
  ): string[] {
    if (!isValidFeature(featureSlug)) {
      throw new BadRequestException({
        code: 'FEATURE_UNKNOWN',
        message: `Unknown feature: ${featureSlug}`,
      });
    }
    if (
      getCoreFeatures(business.type, business.businessKind).includes(
        featureSlug,
      )
    ) {
      throw new BadRequestException({
        code: 'FEATURE_CORE',
        message: `Cannot disable core feature "${featureSlug}" for this business type`,
      });
    }
    if (!business.enabledFeatures.includes(featureSlug)) {
      throw new BadRequestException({
        code: 'FEATURE_NOT_ENABLED',
        message: `Feature "${featureSlug}" is not enabled`,
      });
    }
    const toDisable = [featureSlug];
    for (const dep of getDependents(featureSlug)) {
      if (business.enabledFeatures.includes(dep)) toDisable.push(dep);
    }
    return toDisable;
  }

  private featureLabel(slug: string, type: string): string {
    const feature = getFeatureBySlug(slug);
    return feature?.labels[type] || feature?.labels.default || slug;
  }

  /**
   * Both caches, not just one. `biz-features` is what the backend guard
   * reads; `biz-ctx` is what the web route guard and nav read.
   */
  private async afterFeatureChange(businessId: string, slug: string) {
    await this.invalidateFeatureCache(businessId);
    await this.invalidateBusinessCaches(slug);
  }

  /**
   * Preview what features would change if business type switches.
   */
  async previewTypeChange(businessId: string, newType: string) {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId },
      select: { enabledFeatures: true, type: true, businessKind: true },
    });
    if (!business) throw new NotFoundException('Business not found');

    const newConfig = getFeatureTypeConfig(newType, business.businessKind);
    const allValidSlugs = new Set([
      ...newConfig.coreFeatures,
      ...newConfig.availableFeatures,
    ]);

    const willBeDisabled = business.enabledFeatures.filter(
      (slug) => !allValidSlugs.has(slug),
    );
    const willBeAdded = newConfig.coreFeatures.filter(
      (slug) => !business.enabledFeatures.includes(slug),
    );

    return {
      currentType: business.type,
      newType,
      willBeDisabled: willBeDisabled.map((slug) => ({
        slug,
        label: getFeatureBySlug(slug)?.labels.default || slug,
      })),
      willBeAdded: willBeAdded.map((slug) => ({
        slug,
        label: getFeatureBySlug(slug)?.labels.default || slug,
      })),
      newSlotLimit: newConfig.freeExtraSlots,
    };
  }

  /**
   * Re-validate enabledFeatures when business type changes.
   * - Force-enable new type's core features
   * - Remove features not in new type's available set
   * - Keep extras within new slot limit (oldest-enabled first)
   */
  private async revalidateFeaturesForType(businessId: string, newType: string) {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId },
      select: { enabledFeatures: true, businessKind: true },
    });
    if (!business) return;

    const newConfig = getFeatureTypeConfig(newType, business.businessKind);
    const allValidSlugs = new Set([
      ...newConfig.coreFeatures,
      ...newConfig.availableFeatures,
    ]);

    // Start with core features for the new type
    const newEnabled = new Set(newConfig.coreFeatures);

    // Keep currently enabled features that are still valid for the new type
    const keptExtras: string[] = [];
    for (const slug of business.enabledFeatures) {
      if (newConfig.coreFeatures.includes(slug)) continue; // already added
      if (allValidSlugs.has(slug)) {
        keptExtras.push(slug);
      }
    }

    // Respect the Free picks: on FREE keep the first `freeExtraSlots` picks
    // (oldest first); other extras the type offers stay.
    const { tier } = await this.getBusinessTier(businessId);
    const free = tierRank(tier) === 0;
    let picks = 0;
    for (const slug of keptExtras) {
      if (free && FREE_PICK_SLUGS.includes(slug)) {
        if (picks >= newConfig.freeExtraSlots) continue;
        picks++;
      }
      newEnabled.add(slug);
    }

    await this.prisma.business.update({
      where: { id: businessId },
      data: { enabledFeatures: Array.from(newEnabled) },
    });
  }
}

/** Object keys a plain-record read would trip over (`chart[k] = v`). */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** RX-14: `labels.sizeChart` is `{ size: measurement }` within the limits. */
function assertSizeChart(chart: unknown): void {
  const L = LABEL_SETTINGS_LIMITS;
  const entries =
    chart && typeof chart === 'object' && !Array.isArray(chart)
      ? Object.entries(chart as Record<string, unknown>)
      : null;
  const ok =
    entries !== null &&
    entries.length <= L.sizeChartEntries &&
    entries.every(
      ([k, v]) =>
        k.trim() !== '' &&
        k.length <= L.sizeKey &&
        !RESERVED_KEYS.has(k) &&
        typeof v === 'string' &&
        v.trim() !== '' &&
        v.length <= L.sizeValue,
    );
  if (!ok) {
    throw new BadRequestException({
      code: 'LABEL_SIZE_CHART_INVALID',
      message: `The size chart takes up to ${L.sizeChartEntries} sizes, each with a measurement of up to ${L.sizeValue} characters.`,
    });
  }
}

/**
 * Check a settings change set and return the sections it touches (BE-SET-02,
 * -06). Hours are an open record on the DTOs, so they are checked here (a
 * malformed week is a coded 400) and rewritten with `Monday`…`Sunday` keys.
 * Mutates `changes.businessHours` in place.
 */
export function prepareSettingsChanges(
  changes: Record<string, unknown>,
): SettingsSection[] {
  if (changes.businessHours !== undefined) {
    const result = normaliseBusinessHoursInput(changes.businessHours);
    if (result.ok === false) {
      const checked = result as { day: string | null; reason: string };
      throw new BadRequestException({
        code: 'BUSINESS_HOURS_INVALID',
        message:
          checked.reason === 'same_open_close'
            ? `${checked.day}: opening and closing times are the same.`
            : checked.reason === 'invalid_time'
              ? `${checked.day}: enter both times as HH:MM (24-hour).`
              : checked.reason === 'unknown_day'
                ? `"${checked.day}" is not a day of the week.`
                : 'Business hours must be an object keyed by weekday.',
        details: { day: checked.day, reason: checked.reason },
      });
    }
    changes.businessHours = (result as { hours: unknown }).hours;
  }
  // RX-14: the size chart is an open record on the DTO, checked here.
  const labels = changes.labels as { sizeChart?: unknown } | undefined;
  if (labels?.sizeChart !== undefined) assertSizeChart(labels.sizeChart);
  const sections = (Object.keys(changes) as BusinessSettingsField[])
    .filter(
      (k) => k in BUSINESS_SETTINGS_FIELD_SECTIONS && changes[k] !== undefined,
    )
    .map((k) => BUSINESS_SETTINGS_FIELD_SECTIONS[k] as SettingsSection);
  return [...new Set(sections)];
}
