import { pauseCampaignsForFeatureOff } from 'src/lib/customers/send-safety';
import {
  Injectable,
  Inject,
  forwardRef,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import { CATALOG_CHANGE_SCOPES, RETENTION } from '@ocopus/domain';
import { CatalogRepository } from 'src/modules/catalog';
import {
  BUSINESS_CREATED_EVENT,
  BusinessCreatedEvent,
  emitUsageEvent,
} from 'src/lib/events/usage.events';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma';
import { CloudinaryService } from 'src/lib/common/upload';
import {
  CreateBusinessDto,
  UpdateBusinessDto,
  UpdateBusinessSettingsDto,
} from './dto';
import { getEffectivePermissions } from 'src/lib/auth/roles.constants';
import {
  Business,
  BusinessContext,
  BusinessListItem,
  BusinessPlanSummary,
} from './interfaces';
import { getFeatureTypeConfig } from './config/feature-registry';
import type { BusinessId, SettingsSection, UserId } from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { SubscriptionService } from 'src/modules/subscription';
import {
  loadEndingGrants,
  resolveEntitlement,
  type EntitlementPrisma,
} from 'src/lib/billing';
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
import {
  assertNoWarehouseBoard,
  settingsColumns,
  uploadLogoIfData,
  withPalette,
} from './business-records';
import {
  auditBusinessCreated,
  cancelOwnerDeletion,
  createOwnerMembership,
  creatableBusinessKind,
  newBusinessData,
  seedExpenseCategories,
  type FranchiseCreateContext,
} from './business-create';
import {
  assertSectionVersions,
  changedType,
  fssaiUpdateOf,
  isIdentityChange,
  mergeSettingsChanges,
  nestedSettingsUpdate,
  prepareLogo,
  readCatalogBefore,
  readUpdateBefore,
  updateColumns,
  validateUpdate,
  withFssaiNumber,
  type PreparedLogo,
  type UpdateBefore,
} from './business-update-steps';
import {
  assertDistinctSwap,
  featureLabel,
  featuresView,
  isFreePlan,
  planDisable,
  planEnable,
  planSwap,
  revalidatedFeatures,
  typeChangePreview,
  type FeatureState,
} from './business-feature-rules';
import { billingSummary } from './business-billing-summary';
import { prepareSettingsChanges } from './business-settings-changes';

// Public helpers that used to live here; their importers keep this path.
export { withPalette } from './business-records';
export { prepareSettingsChanges } from './business-settings-changes';

/** The caller and the business a feature change acts on. */
interface BusinessActor {
  businessId: BusinessId;
  userId: UserId;
}

/** One feature switched by a caller. */
interface FeatureToggle extends BusinessActor {
  featureSlug: string;
}

/** One feature change's plan and its audit row. */
interface FeatureChange {
  enabledFeatures: string[];
  disabled: string[];
  action: string;
  details: Record<string, unknown>;
}

/** What an update writes, worked out before the transaction. */
interface UpdatePlan {
  id: string;
  dto: UpdateBusinessDto;
  updateData: Record<string, unknown>;
  touchesIdentity: boolean;
  nestedSections: SettingsSection[];
  /** The plan tier, read before the transaction when the type changes. */
  plan: BusinessTier | null;
}

/** What `getBusinessTier` returns. */
type BusinessTier = Parameters<typeof isFreePlan>[0];

/** The locked row's feature state (`slug` busts the context cache). */
type LockedFeatureRow = FeatureState & { businessKind: string; slug: string };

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
    if (!this.catalog || !isMemberCurrencyChange(before, after)) {
      return undefined;
    }
    return this.catalog.bumpRevisionInTx(tx, after.id);
  }

  private emitCatalogBump(
    businessId: BusinessId,
    revision: number | undefined,
  ) {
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
   *
   * Steps: validate the kind → slug → logo → one transaction (row, owner,
   * plan, audit, defaults, the caller's `inTx`) → post-commit hooks.
   */
  async create(
    dto: CreateBusinessDto,
    ownerId: UserId,
    franchiseContext?: FranchiseCreateContext,
  ): Promise<Business> {
    const businessKind = creatableBusinessKind(dto, franchiseContext);
    // No location limit (D6): every business pays for its own plan. The
    // abuse cap is the once-per-owner trial (startBusinessPlan below).
    const slug = await this.generateSlug(dto.name);
    const logoUrl = await uploadLogoIfData(this.cloudinaryService, dto.logo);
    const data = newBusinessData({
      dto,
      ownerId,
      slug,
      businessKind,
      logoUrl,
      franchiseContext,
    });

    const business = await this.prisma.$transaction(async (tx) => {
      const biz = await tx.business.create({ data });
      await cancelOwnerDeletion(tx, ownerId);
      await createOwnerMembership(tx, biz.id, ownerId);
      // The business's first plan row: the owner's one trial, or Free
      // (platform-admin brief §3.5, pa25).
      const plan = await this.subscriptionService.startBusinessPlan(tx, {
        businessId: biz.id,
        ownerId,
      });
      await auditBusinessCreated(tx, {
        business: biz,
        ownerId,
        businessKind,
        planKind: plan.kind,
        franchiseContext,
      });
      await seedExpenseCategories(tx, biz.id);
      await franchiseContext?.inTx?.(tx, biz);
      return biz;
    });

    await this.afterCreate(business, ownerId);
    return business;
  }

  /** After commit: the owner's switcher list and usage statistics. */
  private async afterCreate(business: Business, ownerId: UserId) {
    this.logger.log(
      `Business created: ${business.name} (${business.id}) by user ${ownerId}`,
    );
    await this.cacheManager.del(accessCacheKeys.userBusinesses(ownerId));
    // Business-level usage statistics (PostHog plan §1.7).
    emitUsageEvent(
      this.eventEmitter,
      BUSINESS_CREATED_EVENT,
      new BusinessCreatedEvent(business.id, business.type),
    );
  }

  async findById(id: BusinessId): Promise<Business | null> {
    return this.prisma.business.findUnique({
      where: { id },
    });
  }

  async findByIdOrFail(id: BusinessId): Promise<Business> {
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

  async findByOwnerId(ownerId: UserId): Promise<Business[]> {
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
  async getUserBusinesses(userId: UserId): Promise<BusinessListItem[]> {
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
    id: BusinessId,
    dto: UpdateBusinessDto,
    userId: UserId,
  ): Promise<Business> {
    const existing = await this.findByIdOrFail(id);
    const touchesIdentity = isIdentityChange(dto);
    // CH-3b: every refusal first, the logo upload last, so a refused request
    // leaves no orphaned Cloudinary asset.
    const nestedSections = validateUpdate(
      dto,
      touchesIdentity,
      prepareSettingsChanges,
    );
    // A type change revalidates features against the plan; read the tier
    // before the transaction (no non-DB awaits in a tx body, and the lock is
    // held as briefly as possible).
    const plan =
      dto.type && dto.type !== existing.type
        ? await this.getBusinessTier(id)
        : null;
    const logo = await prepareLogo(this.cloudinaryService, dto.logo);

    const {
      row: business,
      catalogRevision,
      typeChanged,
    } = await this.writeUpdateOrDropLogo(logo, () =>
      this.prisma.$transaction((tx) =>
        this.writeUpdateInTx(tx, {
          id,
          dto,
          updateData: updateColumns(dto, logo.value),
          touchesIdentity,
          nestedSections,
          plan,
        }),
      ),
    );
    this.emitCatalogBump(id, catalogRevision);
    // The guard enforces `biz-features`; without the bust the old type's
    // feature set stayed enforced for up to five minutes (IDT-28).
    if (typeChanged) await this.invalidateFeatureCache(id);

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

  /**
   * The update's writes. Always under the row lock: identity is versioned in
   * the settings blob (BE-SET-02), and a nested settings write merges into
   * the blob as committed, so a parallel save of another section isn't lost.
   */
  private async writeUpdateInTx(
    tx: Prisma.TransactionClient,
    plan: UpdatePlan,
  ) {
    const { id, dto, updateData } = plan;
    let currentSettings = await readSettingsForUpdate(tx, id);
    // CH-3b: no warehouse public-board check here. The nested `settings`
    // DTO (CreateBusinessSettingsDto) has no `display`, so the global
    // whitelist strips it before this runs; the board is only switched by
    // `PATCH …/settings`, which keeps the check (both pinned in
    // business-update-nested-settings.spec).
    const before =
      dto.settings || dto.type ? await readUpdateBefore(tx, id) : null;
    const enabledFeatures = await this.featuresForTypeChange(tx, plan, before);
    if (enabledFeatures) updateData.enabledFeatures = enabledFeatures;
    const fssai = fssaiUpdateOf(dto.fssaiNumber);
    if (fssai !== undefined) {
      // CQ-16: merged into `businessInfo` as committed, under the row lock.
      const row = await tx.business.findUnique({
        where: { id },
        select: { businessInfo: true },
      });
      updateData.businessInfo = withFssaiNumber(row?.businessInfo, fssai);
    }
    if (plan.touchesIdentity) {
      assertSettingsVersion(currentSettings, 'identity', dto.expectedVersion);
      currentSettings = bumpSettingsVersions(currentSettings, ['identity']);
      updateData.settings = currentSettings;
    }
    if (dto.settings) {
      Object.assign(
        updateData,
        nestedSettingsUpdate(
          currentSettings,
          dto.settings,
          plan.nestedSections,
        ),
      );
    }

    const row = await tx.business.update({
      where: { id },
      data: updateData,
    });
    const catalogRevision = await this.bumpCatalogOnCurrencyChange(
      tx,
      before,
      row,
    );
    return { row, catalogRevision, typeChanged: !!enabledFeatures };
  }

  /**
   * A type change's revalidated `enabledFeatures` (`revalidatedFeatures`: new
   * core on, unavailable off, Free picks kept oldest first), or null when the
   * type doesn't change. CH-3b: computed from the row read under the
   * update's lock and written by the same statement, so a concurrent feature
   * toggle (which takes the same lock) can't be lost, and a failure rolls
   * the type change back with it. The type is compared with the locked row,
   * not the pre-read; the plan is read before the transaction, except when
   * the type moved under us between the two reads (then on `tx`, so the
   * request never waits on a second pool connection while holding the lock).
   */
  private async featuresForTypeChange(
    tx: Prisma.TransactionClient,
    plan: UpdatePlan,
    before: UpdateBefore | null,
  ): Promise<string[] | null> {
    const newType = changedType(before, plan.dto.type);
    if (!before || !newType) return null;
    const tier = plan.plan ?? (await this.getBusinessTier(plan.id, tx));
    return revalidatedFeatures({
      enabledFeatures: before.enabledFeatures,
      newConfig: getFeatureTypeConfig(newType, before.businessKind),
      free: isFreePlan(tier),
    });
  }

  /**
   * Runs the update's transaction; when it fails, deletes the logo this
   * request uploaded (CH-3b) so a refused or rolled-back update leaves no
   * orphaned asset, then rethrows. `deleteImage` logs and swallows its own
   * failure, so the caller always sees the original error.
   */
  private async writeUpdateOrDropLogo<T>(
    logo: PreparedLogo,
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (logo.uploadedPublicId) {
        await this.cloudinaryService.deleteImage(logo.uploadedPublicId);
      }
      throw error;
    }
  }

  async updateSettings(
    id: BusinessId,
    dto: UpdateBusinessSettingsDto,
    userId: UserId,
  ): Promise<Business> {
    const { expectedVersions, ...changes } = dto;
    const sections = prepareSettingsChanges(changes);

    // Merge under the business row lock (business-settings.util).
    const { row: updated, catalogRevision } = await this.prisma.$transaction(
      async (tx) => {
        const currentSettings = await readSettingsForUpdate(tx, id);
        const before = await readCatalogBefore(tx, id);
        assertNoWarehouseBoard(before?.businessKind, changes.display);
        assertSectionVersions(currentSettings, sections, expectedVersions);
        const updatedSettings = bumpSettingsVersions(
          mergeSettingsChanges(currentSettings, changes),
          sections,
        );
        // This endpoint can change currency/timezone without going through
        // `update()`, so it needs the same column mirroring or the columns
        // drift silently away from the blob.
        const row = await tx.business.update({
          where: { id },
          data: {
            settings: updatedSettings,
            ...settingsColumns(updatedSettings),
          },
        });
        return {
          row,
          catalogRevision: await this.bumpCatalogOnCurrencyChange(
            tx,
            before,
            row,
          ),
        };
      },
    );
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
    id: BusinessId,
    imageData: string,
    userId: UserId,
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
    id: BusinessId,
    userId: UserId,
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

    // CH-3b: one transaction, so a closure never commits with its pending
    // transfer invite still live (or the invite revoked without the closure).
    await this.prisma.$transaction([
      this.prisma.business.update({
        where: { id },
        data: {
          status: 'deleted',
          closingRequestedAt: now,
          closingRequestedBy: userId,
          closingSource: 'owner',
          closingPurgeAfter,
        },
      }),
      // RX-35: a pending ownership transfer dies with the closure (a restore
      // doesn't bring the old code back).
      this.prisma.franchiseInvite.updateMany({
        where: { businessId: id, kind: 'transfer', status: 'pending' },
        data: { status: 'revoked' },
      }),
    ]);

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
    id: BusinessId,
    userId: UserId,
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
    userId: UserId,
    businessId: BusinessId,
  ): Promise<{ business: Business; role: string } | null> {
    return this.findWithAccess(userId, { id: businessId });
  }

  /**
   * Get a business by slug along with the user's role in one query.
   * Returns null if business not found or user has no access.
   */
  async findBySlugWithAccess(
    userId: UserId,
    slug: string,
  ): Promise<{ business: Business; role: string } | null> {
    return this.findWithAccess(userId, { slug });
  }

  private async findWithAccess(
    userId: UserId,
    where: { id: string } | { slug: string },
  ): Promise<{ business: Business; role: string } | null> {
    const business = await this.prisma.business.findUnique({ where });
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
    userId: UserId,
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
    const base =
      (await this.cacheManager.get<ContextBase>(cacheKey)) ??
      (await this.loadContextBase(slug));
    if (!base) return null;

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

  /** The cacheable part of the context: the row and its plan. */
  private async loadContextBase(slug: string): Promise<ContextBase | null> {
    const business = await this.prisma.business.findUnique({
      where: { slug },
    });
    if (!business) return null;

    // This business's plan (per business, brief §3.1). The context
    // generation is bumped by every billing change (invalidateBusinessBilling).
    const now = new Date();
    const entitlement = await resolveEntitlement(this.prisma, business.id, now);
    // Pricing v3 P3: the grandfather / comp grants that end, for the
    // owner's notice (one more read, only when the business has grants).
    const endingGrants = entitlement.grants.length
      ? await loadEndingGrants(this.prisma, business.id, now)
      : [];
    return {
      business,
      billing: billingSummary(
        entitlement,
        endingGrants,
        business.featureGraceExpiresAt,
      ),
    };
  }

  async checkUserAccess(
    userId: UserId,
    businessId: BusinessId,
  ): Promise<boolean> {
    return !!(await resolveBusinessMembership(this.prisma, userId, businessId));
  }

  async getUserRole(
    userId: UserId,
    businessId: BusinessId,
  ): Promise<string | null> {
    return this.roleIn(userId, businessId);
  }

  /**
   * The caller's role in a business, by the same resolver the guard uses —
   * so `/business/:id`, slug and context routes agree with every
   * `business/:businessId/*` route on banned users, franchise mapping and
   * status, and direct-vs-franchise ranking (IDT-13, H2, M1, L6).
   */
  private async roleIn(
    userId: UserId,
    businessId: BusinessId,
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
  private async invalidateFeatureCache(businessId: BusinessId): Promise<void> {
    await invalidateBusinessFeatureCache(this.cacheManager, businessId);
  }

  /** A free, non-reserved slug from the name (`generateBusinessSlug`). */
  private generateSlug(name: string): Promise<string> {
    return generateBusinessSlug(this.prisma, name);
  }

  /** The business's own plan tier (the one resolver, BE-PA-11). */
  private async getBusinessTier(
    businessId: BusinessId,
    client: EntitlementPrisma = this.prisma,
  ) {
    const entitlement = await resolveEntitlement(client, businessId);
    return {
      planSlug: entitlement.plan.slug,
      tier: entitlement.tier as string,
      // Pricing v3 §2.2: feature grants (a tier grant is already in `tier`).
      grants: entitlement.grants,
    };
  }

  async getFeatures(businessId: BusinessId) {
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

    const plan = await this.getBusinessTier(businessId);
    return featuresView(business, plan);
  }

  /**
   * Feature toggles (PRD 16 §5.13, BE-SET-07). Each runs as one transaction
   * on the locked business row: two owners toggling at once used to read the
   * same `enabledFeatures`, and the second write dropped the first change.
   * Every change is audit-logged, and every refusal carries a code.
   */
  async enableFeature(
    businessId: BusinessId,
    userId: UserId,
    featureSlug: string,
  ) {
    const plan = await this.getBusinessTier(businessId);
    return this.toggleFeature({ businessId, userId, featureSlug }, (row) =>
      planEnable(row, featureSlug, plan),
    );
  }

  async disableFeature(
    businessId: BusinessId,
    userId: UserId,
    featureSlug: string,
  ) {
    return this.toggleFeature({ businessId, userId, featureSlug }, null);
  }

  /**
   * One feature on (`planOn` decides what turns on with it) or, with no
   * `planOn`, off with its enabled dependents.
   */
  private async toggleFeature(
    toggle: FeatureToggle,
    planOn: ((row: LockedFeatureRow) => string[]) | null,
  ) {
    const { featureSlug, ...actor } = toggle;
    const on = planOn !== null;
    const { business, changed, enabledFeatures } = await this.changeFeatures(
      actor,
      (row) => {
        const slugs = planOn ? planOn(row) : planDisable(row, featureSlug);
        return {
          changed: slugs,
          enabledFeatures: on
            ? [...row.enabledFeatures, ...slugs]
            : row.enabledFeatures.filter((f) => !slugs.includes(f)),
          disabled: on ? [] : slugs,
          action: on ? 'business.feature_enabled' : 'business.feature_disabled',
          details: {
            feature: featureSlug,
            [on ? 'enabled' : 'disabled']: slugs,
          },
        };
      },
    );
    const label = featureLabel(featureSlug, business);
    return {
      message: `Feature "${label}" ${on ? 'enabled' : 'disabled'}`,
      enabledFeatures,
      enabled: on ? changed : ([] as string[]),
      disabled: on ? ([] as string[]) : changed,
    };
  }

  /**
   * Swap one extra feature for another in one transaction (BE-25): turn
   * `disable` off (with its dependents), then `enable` on (with its
   * dependencies) counting the freed slots. Either both happen or neither
   * does, so a full FREE plan never loses a feature to a failed enable.
   */
  async swapFeatures(
    businessId: BusinessId,
    userId: UserId,
    disableSlug: string,
    enableSlug: string,
  ) {
    const swapSlugs = { disableSlug, enableSlug };
    assertDistinctSwap(swapSlugs);
    const plan = await this.getBusinessTier(businessId);
    const { business, toDisable, toEnable, enabledFeatures } =
      await this.changeFeatures({ businessId, userId }, (row) => {
        const swap = planSwap(row, swapSlugs, plan);
        return {
          toDisable: swap.toDisable,
          toEnable: swap.toEnable,
          enabledFeatures: [...swap.remaining, ...swap.toEnable],
          disabled: swap.toDisable,
          action: 'business.feature_swapped',
          details: { disabled: swap.toDisable, enabled: swap.toEnable },
        };
      });
    return {
      message: `Swapped "${featureLabel(disableSlug, business)}" for "${featureLabel(enableSlug, business)}"`,
      enabledFeatures,
      enabled: toEnable,
      disabled: toDisable,
    };
  }

  /**
   * The feature-change transaction: lock the row, plan the change, write the
   * new set, pause campaigns if they went off, audit through `tx`; then bust
   * both feature caches.
   */
  private async changeFeatures<T extends FeatureChange>(
    actor: BusinessActor,
    planChange: (row: LockedFeatureRow) => T,
  ): Promise<T & { business: LockedFeatureRow }> {
    const { businessId, userId } = actor;
    const result = await this.prisma.$transaction(async (tx) => {
      const business = await this.lockFeatureRow(tx, businessId);
      const change = planChange(business);
      await tx.business.update({
        where: { id: businessId },
        data: { enabledFeatures: change.enabledFeatures },
      });
      if (change.disabled.includes('campaigns')) {
        await pauseCampaignsForFeatureOff(tx, businessId);
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: change.action,
          resource: 'business',
          resourceId: businessId,
          details: change.details as Prisma.InputJsonValue,
        },
      });
      return { ...change, business };
    });

    await this.afterFeatureChange({
      id: businessId,
      slug: result.business.slug,
    });
    return result;
  }

  /** Lock the business row and read its feature state. */
  private async lockFeatureRow(
    tx: Prisma.TransactionClient,
    businessId: BusinessId,
  ): Promise<LockedFeatureRow> {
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

  /**
   * Both caches, not just one. `biz-features` is what the backend guard
   * reads; `biz-ctx` is what the web route guard and nav read.
   */
  private async afterFeatureChange(business: { id: string; slug: string }) {
    await this.invalidateFeatureCache(business.id);
    await this.invalidateBusinessCaches(business.slug);
  }

  /**
   * Preview what features would change if business type switches.
   */
  async previewTypeChange(businessId: BusinessId, newType: string) {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId },
      select: { enabledFeatures: true, type: true, businessKind: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    return typeChangePreview(business, newType);
  }
}

/** The context's cached part (`getBusinessContext`). */
interface ContextBase {
  business: Business;
  billing: BusinessPlanSummary;
}

/** A franchise member whose currency moved (LOC-1). */
function isMemberCurrencyChange(
  before: { currency: string } | null,
  after: { currency: string; franchiseId: string | null },
): boolean {
  if (!before || !after.franchiseId) return false;
  return before.currency !== after.currency;
}
