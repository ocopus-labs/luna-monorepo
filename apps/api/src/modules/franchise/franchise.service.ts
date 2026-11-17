import {
  Injectable,
  Inject,
  Optional,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { withoutSecrets } from 'src/lib/common/utils/business-settings.util';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma';
import { Prisma } from '@prisma/client';
import {
  CreateFranchiseDto,
  UpdateFranchiseDto,
  AddBusinessToFranchiseDto,
  InviteFranchiseUserDto,
  UpdateFranchiseUserDto,
  franchiseSettingsOf,
} from './dto';
import type {
  FranchiseAnalyticsDto,
  FranchiseAuditTrailResponseDto,
  FranchiseCompareDto,
} from './dto/franchise-response.dto';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import {
  generateBusinessSlug,
  invalidateBusinessAccess,
  invalidateFranchiseAccess,
} from 'src/lib/common/utils';
import { type AnalyticsRangeQuery, type CompareMode } from 'src/lib/reporting';
import { HqSalesReader } from './hq-sales';
import { loadRoster, visibleRoster, type HqMember } from './hq-members';
import { BusinessService } from 'src/modules/business';
import type { CreateBusinessDto } from 'src/modules/business';
import { SubscriptionService } from 'src/modules/subscription';
import { CloudinaryService } from 'src/lib/common/upload';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TenantContext } from 'src/lib/tenant';
import { CATALOG_CHANGE_SCOPES, isWarehouse } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { CatalogRepository } from 'src/modules/catalog';
import {
  FRANCHISE_ROLES,
  franchiseRoleSeesMoney,
  hqScope,
  readFranchiseRole,
  recordFranchiseAudit,
  recordFranchiseAudits,
  assertOutletEligible,
  restampVisibleFrom,
} from 'src/lib/franchise';
import {
  franchiseCoverageRefusal,
  hqWritable,
  outletCoverage,
  summarizeCoverage,
  type CoverageSummary,
  type OutletCoverage,
} from 'src/lib/billing';

/** LOC-1: what a leaving outlet's franchise columns are cleared to. */
const NOT_IN_FRANCHISE = {
  franchiseRelation: null,
  hqAccess: null,
  franchiseJoinedAt: null,
  franchiseVisibleFrom: null,
} as const;

/**
 * What a (re)joining outlet's HQ scope starts from, in the join's
 * transaction: RX-34 no area scope (any row left from an earlier membership
 * never comes back to life), and ML-1 HQ's history window by ownership (the
 * franchise owner's own business: its first day; anyone else's: this join).
 */
async function joinedOutletScopeInTx(
  tx: Prisma.TransactionClient,
  businessId: string,
): Promise<void> {
  await tx.franchiseUserOutlet.deleteMany({ where: { businessId } });
  await restampVisibleFrom(tx, [businessId]);
}

/** A catalog-moving transaction's budget (the catalog writer's). */
const MEMBERSHIP_TX = { timeout: 30_000, maxWait: 10_000 } as const;
/** A link bumps every named outlet (a menu read and a price book each). */
const BRAND_LINK_TX = { timeout: 120_000, maxWait: 10_000 } as const;

/** CAT-8b: what a (deprecated) `sync-menu` / `menu-template` call did. */
export interface BrandLinkResult {
  deprecated: true;
  message: string;
  outlets: Array<{ businessId: string; revision: number; linked: boolean }>;
}
/**
 * Deleting a franchise bumps every outlet (a menu read and a price book
 * each) in one transaction: a wider budget (about 50 outlets, §3.5).
 */
const FRANCHISE_DELETE_TX = { timeout: 120_000, maxWait: 10_000 } as const;

// Franchise roles and the money rule live in `src/lib/franchise` (shared by
// `hqScope`); re-exported here for the module's existing importers.
export { FRANCHISE_ROLES, readFranchiseRole, franchiseRoleSeesMoney };

/** Brand slugs the web uses as routes under `/franchise/` (RX-38). */
const RESERVED_BRAND_SLUGS = new Set(['new', 'join', 'transfers', 'slug']);

/**
 * Audit resources HQ may see in its activity view (B5): operations, catalog,
 * money, stock and setup. Anything else (customers, privacy requests,
 * reservations, loyalty, reviews, campaigns, deliveries, assistant, API keys,
 * exports) stays with the outlet. An allowlist, so a new resource is hidden
 * until someone decides HQ should see it.
 */
export const HQ_AUDIT_RESOURCES = [
  'business',
  'order',
  'payment',
  'refund',
  'table',
  'menu',
  'menu_item',
  'modifier_group',
  'recipe',
  'production_batch',
  'inventory',
  'stock_count',
  'purchase_order',
  'supplier',
  'cash_drawer',
  'expense',
  'tax',
  'device',
  'kitchen_station',
  'ordering',
  'storefront_settings',
  'delivery_band',
  'franchise',
] as const;

/** The franchise menu/settings pushes are off until F7 (B2/B3). */
function featureUnavailable(feature: string): ConflictException {
  return new ConflictException({
    code: 'FEATURE_UNAVAILABLE',
    message:
      'Brand menu and settings pushes are switched off until the central menu ships.',
    details: { feature },
  });
}

/**
 * RX-42: a member's open HQ member invites, revoked when they leave or stop
 * being an owner (an invite is only as good as the owner who sent it).
 */
async function revokeInvitesBy(
  tx: Prisma.TransactionClient,
  franchiseId: string,
  invitedByUserId: string,
): Promise<void> {
  await tx.franchiseInvite.updateMany({
    where: { franchiseId, kind: 'member', status: 'pending', invitedByUserId },
    data: { status: 'revoked' },
  });
}

/** RX-08: a warehouse belongs to the brand it supplies. */
export function warehouseStaysInBrand(): ConflictException {
  return new ConflictException({
    code: 'WAREHOUSE_STAYS_IN_BRAND',
    message:
      "A warehouse stays in the brand it supplies. It can't leave the franchise, and it can only be handed to an owner of the brand.",
  });
}

/** Each outlet as a coverage refusal names it (ids and names only). */
function refusalOutlets(
  outlets: ReadonlyArray<{ id: string; name: string }>,
  coverage: ReadonlyMap<string, OutletCoverage>,
) {
  return outlets.map((o) => {
    const c = coverage.get(o.id);
    return {
      businessId: o.id,
      name: o.name,
      state: c?.state ?? ('uncovered' as const),
      graceUntil: c?.graceUntil ?? null,
    };
  });
}

@Injectable()
export class FranchiseService {
  private readonly logger = new Logger(FranchiseService.name);

  constructor(
    private prisma: PrismaService,
    private businessService: BusinessService,
    private subscriptionService: SubscriptionService,
    private cloudinaryService: CloudinaryService,
    // Optional only so the existing hand-built specs can omit it; Nest always
    // injects the global cache in the running app.
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
    // Optional for the same reason; relays `catalog:changed` (BE-READ-02).
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
    // LOC-1: a join or leave changes the outlet's effective catalog (the
    // brand catalog enters or leaves it), so it bumps the outlet's catalog
    // revision in the same transaction. Optional only for hand-built specs.
    @Optional()
    private readonly catalog?: CatalogRepository,
  ) {}

  /**
   * LOC-1: tell the outlets whose effective catalog moved (after commit):
   * `catalog:changed` with every scope, so tills and screens refetch.
   */
  emitMembershipCatalogChanged(
    bumps: ReadonlyArray<{ businessId: string; revision: number | undefined }>,
  ): void {
    for (const b of bumps) {
      if (b.revision === undefined) continue;
      emitCatalogChanged(
        this.eventEmitter,
        b.businessId,
        b.revision,
        CATALOG_CHANGE_SCOPES,
      );
    }
  }

  /** Throws unless `userId` is the franchise's founding owner (`ownerId`). */
  async assertFoundingOwner(
    franchiseId: string,
    userId: string,
    action: string,
  ): Promise<void> {
    const franchise = await this.prisma.franchise.findUnique({
      where: { id: franchiseId },
      select: { ownerId: true },
    });
    if (!franchise || franchise.ownerId !== userId) {
      throw new ForbiddenException({
        code: 'FOUNDING_OWNER_REQUIRED',
        message: `Only the founding franchise owner can ${action}.`,
      });
    }
  }

  /**
   * Who may take franchise ownership away (L7): only the founding owner
   * (`Franchise.ownerId`) may demote, deactivate or remove another franchise
   * owner, and nobody may do so to the founding owner — transferring founding
   * ownership stays a platform-admin action. The last-active-owner rule still
   * applies on top. Non-owner targets fall straight through.
   */
  private async assertMayRemoveOwnership(
    franchiseId: string,
    target: { userId: string; role: string; status: string },
    actorUserId: string,
    action: string,
  ): Promise<void> {
    if (target.role !== USER_ROLES.FRANCHISE_OWNER) return;

    const franchise = await this.prisma.franchise.findUnique({
      where: { id: franchiseId },
      select: { ownerId: true },
    });
    if (target.userId === franchise?.ownerId) {
      throw new ForbiddenException({
        code: 'FOUNDING_OWNER_PROTECTED',
        message: `Cannot ${action} the founding franchise owner. Ownership transfer is done by platform support.`,
      });
    }
    await this.assertFoundingOwner(
      franchiseId,
      actorUserId,
      `${action} another owner`,
    );
    await this.assertNotLastActiveFranchiseOwner(franchiseId, target, action);
  }

  /**
   * Throws unless removing/demoting/deactivating `target` leaves the franchise
   * with at least one active owner (IDT-14). A franchise with no owner can
   * never be managed again: every mutation requires `franchise_owner`.
   */
  private async assertNotLastActiveFranchiseOwner(
    franchiseId: string,
    target: { role: string; status: string },
    action: string,
  ): Promise<void> {
    if (
      target.role !== USER_ROLES.FRANCHISE_OWNER ||
      target.status !== 'active'
    ) {
      return;
    }
    const activeOwners = await this.prisma.franchiseUser.count({
      where: {
        franchiseId,
        role: USER_ROLES.FRANCHISE_OWNER,
        status: 'active',
      },
    });
    if (activeOwners <= 1) {
      throw new ForbiddenException({
        code: 'LAST_FRANCHISE_OWNER',
        message: `Cannot ${action} the only active franchise owner. Add another owner first.`,
      });
    }
  }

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

  /**
   * RX-36 (franchise-plan §3.2): HQ writes need at least one covered outlet
   * of the brand (`outletCoverage`): since pricing v4 a same-owner company
   * outlet on Growth or above, or any outlet on Enterprise. Outlets in their
   * read-only grace don't count, so HQ is read-only during grace.
   *
   * - `adding`: an outlet about to join counts too (adding a covered
   *   business is how a brand gets its first coverage). It joins as a
   *   company outlet, so its owner is checked against the brand's owners.
   * - `network`: a franchise-network write (a franchisee join code) needs
   *   an outlet covered by `franchise` (Enterprise); a company outlet on
   *   Growth isn't enough.
   * - A brand with no outlet yet (a fresh draft) passes when the caller may
   *   create a franchise at all (`checkMultiLocationAccess`, as `create`).
   *
   * Refused with 403 `FEATURE_NOT_IN_PLAN`, `details.outlets` naming each
   * outlet's coverage. Never applied to the exits (§3.7): removing an outlet
   * or a member, revoking a code, an outlet leaving, deleting the brand.
   */
  async assertHqWritable(
    franchiseId: string,
    userId: string,
    opts: { adding?: string; now?: Date; network?: boolean } = {},
  ): Promise<void> {
    const now = opts.now ?? new Date();
    const { outlets, coverage, hasFranchisees } = await this.brandCoverage(
      franchiseId,
      now,
      opts.adding,
    );
    // H1: a write in a brand with franchisees reaches them (the brand
    // catalog, shares, promotions, team), so it needs Enterprise coverage.
    const network = !!opts.network || hasFranchisees;
    if (hqWritable(coverage.values(), network)) return;
    // A fresh brand founds on the owner's plan; never a franchise-network
    // write, which always needs an Enterprise outlet.
    if (!outlets.length && !network) {
      const access =
        await this.subscriptionService.checkMultiLocationAccess(userId);
      if (access.allowed) return;
    }
    throw franchiseCoverageRefusal(refusalOutlets(outlets, coverage), {
      network,
    });
  }

  /**
   * Pricing v4: a franchise-network HQ write (a franchisee join code) needs
   * an outlet covered by `franchise` (Enterprise); a same-owner company
   * outlet on Growth isn't enough.
   */
  assertNetworkWritable(
    franchiseId: string,
    userId: string,
    now = new Date(),
  ): Promise<void> {
    return this.assertHqWritable(franchiseId, userId, { now, network: true });
  }

  /**
   * The brand's active outlets and each one's coverage; `adding` is
   * an outlet about to join, whose coverage is read too. Cross-tenant: the
   * caller has already checked HQ membership.
   */
  private brandCoverage(franchiseId: string, now: Date, adding?: string) {
    return TenantContext.runCrossTenant(async () => {
      // Every outlet still in the brand: the brand catalog reaches suspended
      // ones too, so they count for the network rule (H1).
      const rows = await this.prisma.business.findMany({
        where: { franchiseId, status: { not: 'deleted' } },
        select: { id: true, name: true, status: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const ids = rows.map((r) => r.id);
      if (adding && !ids.includes(adding)) ids.push(adding);
      const joining = adding ? { businessId: adding, franchiseId } : undefined;
      const all = await outletCoverage(this.prisma, ids, now, undefined, {
        joining,
      });
      // Active outlets only make HQ writable, as HQ reports: a suspended or
      // closing outlet keeps its plan but never opens HQ (RX-36 review M2).
      const outlets = rows
        .filter((r) => r.status === 'active')
        .map(({ id, name }) => ({ id, name }));
      const live = new Set([
        ...outlets.map((o) => o.id),
        ...(adding ? [adding] : []),
      ]);
      const coverage = new Map([...all].filter(([id]) => live.has(id)));
      // Pricing v4 H1: any outlet that isn't the founder's own (a franchisee,
      // a co-owner's, one transferred away) makes this a franchise network.
      const hasFranchisees = rows.some((r) => all.get(r.id)?.company !== true);
      return { outlets, coverage, hasFranchisees };
    });
  }

  /**
   * RX-36: the brand's coverage counts for its header and gates (`writable`
   * = HQ changes allowed). Counts only; per-outlet coverage comes with the
   * outlet list and the reports, inside the caller's HQ scope.
   */
  async getCoverageSummary(
    franchiseId: string,
    userId: string,
    role: string | null,
    now = new Date(),
  ): Promise<CoverageSummary> {
    // Owners see the whole brand; anyone else only the outlets in their HQ
    // scope (an area manager never learns about outlets outside it). The
    // write gate (`writable`) is brand-wide either way.
    if (role !== 'franchise_owner') {
      const [scope, brand] = await Promise.all([
        hqScope(this.prisma, franchiseId, userId, { now, activeOnly: true }),
        this.brandCoverage(franchiseId, now),
      ]);
      return {
        ...scope.coverage,
        writable: hqWritable(brand.coverage.values(), brand.hasFranchisees),
      };
    }
    const brand = await this.brandCoverage(franchiseId, now);
    return {
      ...summarizeCoverage(
        brand.outlets.map((o) => ({
          state: brand.coverage.get(o.id)?.state ?? 'uncovered',
        })),
      ),
      // Pricing v4 H1: the same rule `assertHqWritable` applies.
      writable: hqWritable(brand.coverage.values(), brand.hasFranchisees),
    };
  }

  async create(dto: CreateFranchiseDto, ownerId: string) {
    // Plan gate. This endpoint previously had no authorization of any kind --
    // any authenticated session could create unlimited franchises, on any plan
    // including free. A franchise is inherently multi-location, so eligibility
    // is the plan's own multi-location allowance rather than a separate flag.
    const access =
      await this.subscriptionService.checkMultiLocationAccess(ownerId);
    if (!access.allowed) {
      // RX-38: coded, so the create wizard can tell a plan refusal from any
      // other 403 and offer the plans (Enterprise founds a brand).
      throw new ForbiddenException({
        code: 'FEATURE_NOT_IN_PLAN',
        message:
          access.message ||
          'Your current plan does not support franchises. Please upgrade.',
        details: { feature: 'company', requiredTier: 'GROWTH' },
      });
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
          // B3: the allowlisted keys only, never raw JSON.
          settings: franchiseSettingsOf(dto.settings),
          branding: dto.branding as Prisma.InputJsonValue | undefined,
          // RX-35: the create wizard's server-side draft.
          incomplete: dto.draft === true,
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

      // A founding owner can't be anonymised, so founding a franchise cancels
      // a pending account deletion, as creating a business does (BE-12).
      await tx.user.updateMany({
        where: { id: ownerId, deletionRequestedAt: { not: null } },
        data: { deletionRequestedAt: null },
      });

      await recordFranchiseAudit(tx, {
        franchiseId: f.id,
        actorUserId: ownerId,
        action: 'franchise.created',
        targetType: 'franchise',
        targetId: f.id,
        details: { draft: dto.draft === true },
      });

      return f;
    });

    this.logger.log(
      `Franchise created: ${franchise.name} (${franchise.id}) by user ${ownerId}`,
    );
    return franchise;
  }

  /**
   * RX-35: finish a draft brand (franchise-plan §2.2 step 1). Owners only;
   * needs at least one live outlet (`FRANCHISE_NO_OUTLETS`). Finishing an
   * already finished brand is a no-op.
   */
  async complete(id: string, userId: string) {
    await this.validateFranchiseAccess(userId, id, FRANCHISE_ROLES.OWNER);
    await this.assertHqWritable(id, userId);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.franchise.findUniqueOrThrow({
        where: { id },
        select: { incomplete: true },
      });
      if (!current.incomplete) {
        return tx.franchise.findUniqueOrThrow({ where: { id } });
      }
      const outlets = await tx.business.count({
        where: { franchiseId: id, status: { not: 'deleted' } },
      });
      if (outlets === 0) {
        throw new ConflictException({
          code: 'FRANCHISE_NO_OUTLETS',
          message: 'Add at least one outlet before finishing the brand.',
        });
      }
      const row = await tx.franchise.update({
        where: { id },
        data: { incomplete: false },
      });
      await recordFranchiseAudit(tx, {
        franchiseId: id,
        actorUserId: userId,
        action: 'franchise.completed',
        targetType: 'franchise',
        targetId: id,
        details: { outlets },
      });
      return row;
    });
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

  /**
   * RX-42: the brand row as a member may read it. The brand-wide counts
   * (`_count`) are the owners' only, as on `GET /franchise`: an area
   * manager's HQ scope is smaller, so it never learns how many outlets or
   * members the brand has.
   */
  forRole<T extends { _count?: unknown }>(franchise: T, role: string) {
    if (readFranchiseRole(role) === USER_ROLES.FRANCHISE_OWNER)
      return franchise;
    const { _count: _hidden, ...rest } = franchise;
    void _hidden;
    return rest;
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

    return franchiseUsers.map((fu) => {
      const userRole = readFranchiseRole(fu.role);
      // RX-38: the brand-wide counts are the owners'. An area manager's HQ
      // scope is smaller, so it never learns how many outlets the brand has.
      const { _count, ...franchise } = fu.franchise;
      return userRole === USER_ROLES.FRANCHISE_OWNER
        ? { ...franchise, _count, userRole }
        : { ...franchise, userRole };
    });
  }

  async update(id: string, dto: UpdateFranchiseDto, userId: string) {
    // The one mutation allowed on a suspended franchise: its owner must be able
    // to set it back to active. A deleted franchise is still refused.
    await this.validateFranchiseAccess(userId, id, ['franchise_owner'], {
      allowSuspended: true,
    });
    // Suspending or reactivating the whole franchise is the founder's call,
    // not a co-owner's (R2-M2).
    if (dto.status !== undefined) {
      await this.assertFoundingOwner(id, userId, 'change the franchise status');
    }
    // RX-36: brand details are an HQ write; suspending or reactivating the
    // brand alone is not (it stops or restores HQ, it adds nothing).
    const content = Object.entries(dto).filter(([k]) => k !== 'status');
    if (content.some(([, v]) => v !== undefined)) {
      await this.assertHqWritable(id, userId);
    }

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
      // B3: the allowlisted keys only, never raw JSON.
      updateData.settings = franchiseSettingsOf(dto.settings);
    if (dto.branding !== undefined)
      updateData.branding = dto.branding as Prisma.InputJsonValue;

    const franchise = await this.prisma.$transaction(async (tx) => {
      const row = await tx.franchise.update({
        where: { id },
        data: updateData,
        include: {
          _count: { select: { businesses: true, staff: true } },
        },
      });
      // RX-34: which fields changed (names only, never their values), and
      // the new status when it moved.
      await recordFranchiseAudit(tx, {
        franchiseId: id,
        actorUserId: userId,
        action:
          dto.status !== undefined
            ? 'franchise.status_changed'
            : 'franchise.updated',
        targetType: 'franchise',
        targetId: id,
        details: {
          fields: Object.keys(updateData),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
      });
      return row;
    });

    // Franchise status gates every location's franchise fallback (M1).
    if (dto.status !== undefined) {
      await invalidateFranchiseAccess(this.cacheManager, this.prisma, id);
    }

    this.logger.log(
      `Franchise updated: ${franchise.name} (${franchise.id}) by user ${userId}`,
    );
    return franchise;
  }

  async delete(id: string, userId: string) {
    await this.validateFranchiseAccess(userId, id, ['franchise_owner']);
    // Deleting the franchise cuts every member's fallback access to every
    // location; only the founding owner may do it (R2-M2).
    await this.assertFoundingOwner(id, userId, 'delete the franchise');

    // B9: the franchise goes and every outlet is unlinked with it (local
    // config again), so it can join another franchise. Each outlet gets a
    // tenant audit row in the same transaction as the unlink.
    // Cross-tenant by design (one audit row per outlet), after the founder
    // check: an MCP session runs inside one business's tenant scope.
    const bumps: Array<{ businessId: string; revision: number | undefined }> =
      [];
    const outletIds = await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => {
        // LOC-1 lock order: the brand catalog first, then outlet heads.
        await this.catalog?.lockBrandCatalogsInTx(tx, [id]);
        await tx.franchise.update({
          where: { id },
          data: { status: 'deleted' },
        });
        const outlets = await tx.business.findMany({
          where: { franchiseId: id },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        const ids = outlets.map((o) => o.id);
        // RX-34: area scopes and open invites die with the franchise.
        await tx.franchiseUserOutlet.deleteMany({ where: { franchiseId: id } });
        await tx.franchiseInvite.updateMany({
          where: { franchiseId: id, status: 'pending' },
          data: { status: 'revoked' },
        });
        // RX-51: the brand supplier master goes too (its contacts and sealed
        // bank details); linked outlet suppliers stay, as the outlets' own
        // (FK ON DELETE SET NULL).
        await tx.brandSupplier.deleteMany({ where: { franchiseId: id } });
        await recordFranchiseAudits(tx, [
          {
            franchiseId: id,
            actorUserId: userId,
            action: 'franchise.deleted',
            targetType: 'franchise',
            targetId: id,
            details: { outlets: ids.length },
          },
          ...ids.map((businessId) => ({
            franchiseId: id,
            actorUserId: userId,
            action: 'franchise.outlet_unlinked',
            targetType: 'outlet' as const,
            targetId: businessId,
            businessId,
            details: { reason: 'franchise_deleted' },
          })),
        ]);
        if (ids.length) {
          await tx.business.updateMany({
            where: { id: { in: ids }, franchiseId: id },
            data: {
              franchiseId: null,
              configSource: 'local',
              ...NOT_IN_FRANCHISE,
            },
          });
          // The brand catalog leaves every outlet's effective catalog (and
          // their overrides of it go).
          for (const businessId of ids) {
            await this.catalog?.clearBrandOverridesInTx(tx, businessId, id);
            bumps.push({
              businessId,
              revision: await this.catalog?.bumpRevisionInTx(tx, businessId),
            });
          }
          await tx.auditLog.createMany({
            data: ids.map((businessId) => ({
              businessId,
              userId,
              action: 'franchise.outlet_unlinked',
              resource: 'business',
              resourceId: businessId,
              details: { franchiseId: id, reason: 'franchise_deleted' },
            })),
          });
        }
        return ids;
      }, FRANCHISE_DELETE_TX),
    );
    this.emitMembershipCatalogChanged(bumps);

    // The outlets no longer point at the franchise: name them explicitly.
    await invalidateFranchiseAccess(this.cacheManager, this.prisma, id, {
      businessIds: outletIds,
    });
    this.logger.log(
      `Franchise ${id} soft-deleted by user ${userId}; ${outletIds.length} outlet(s) unlinked`,
    );
    return { unlinked: outletIds.length };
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
    const business = await this.prisma.business.findUnique({
      where: { id: dto.businessId },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    if (business.franchiseId) {
      throw new ConflictException({
        code: 'OUTLET_IN_FRANCHISE',
        message: 'Business is already part of a franchise',
      });
    }

    // Verify the user owns the business
    if (business.ownerId !== userId) {
      throw new ForbiddenException(
        'You can only add businesses you own to a franchise',
      );
    }
    // RX-35: a deleted, closing or suspended business can't join.
    assertOutletEligible(business);
    // RX-36: after the ownership check, so the answer never says anything
    // about a business the caller doesn't own.
    await this.assertHqWritable(franchiseId, userId, {
      adding: dto.businessId,
    });

    // LOC-1: the join and the outlet's catalog revision bump commit
    // together (the brand catalog joins its effective catalog), brand
    // catalog locked first.
    const { row: updated, revision } = await this.prisma.$transaction(
      (tx) =>
        this.linkOutletInTx(tx, {
          franchiseId,
          businessId: dto.businessId,
          actorUserId: userId,
          relation: 'company',
          hqAccess: 'manager',
          configSource: dto.configSource || 'hybrid',
          franchiseAction: 'franchise.outlet_added',
          expectedOwnerId: userId,
        }),
      MEMBERSHIP_TX,
    );
    this.emitMembershipCatalogChanged([
      { businessId: dto.businessId, revision },
    ]);

    // Franchise members gain access to this location through the guard's
    // franchise fallback; their cached "no access" / switcher lists are stale.
    await invalidateBusinessAccess(
      this.cacheManager,
      this.prisma,
      dto.businessId,
    );
    this.logger.log(
      `Business ${dto.businessId} added to franchise ${franchiseId}`,
    );
    return withoutSecrets(updated);
  }

  /**
   * QA ONB-4: whether the brand's prices include GST, from its oldest live
   * store of the same type (the brand catalog has one price per item, so
   * every outlet must read it the same way). Undefined when the brand has no
   * such store yet: the new outlet then gets the type's default.
   */
  private async brandPricesIncludeTax(
    franchiseId: string,
    type: string | undefined,
    currency: string | undefined,
  ): Promise<boolean | undefined> {
    return this.oldestOutletPricesIncludeTax(
      franchiseId,
      type || 'restaurant',
      currency,
    );
  }

  /**
   * CQ-17b: the price convention HQ edits the brand catalog under, from the
   * brand's oldest live outlet selling in the catalog's currency (any type).
   * Null when no outlet has opened yet, so the editor doesn't guess.
   */
  async brandCatalogPricesIncludeTax(
    franchiseId: string,
    currency: string,
  ): Promise<boolean | null> {
    return (
      (await this.oldestOutletPricesIncludeTax(
        franchiseId,
        undefined,
        currency,
      )) ?? null
    );
  }

  private async oldestOutletPricesIncludeTax(
    franchiseId: string,
    type: string | undefined,
    currency: string | undefined,
  ): Promise<boolean | undefined> {
    const sibling = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findFirst({
        where: {
          franchiseId,
          ...(type ? { type } : {}),
          // Only a sibling selling the same brand prices (same currency).
          ...(currency ? { currency } : {}),
          status: { not: 'deleted' },
          NOT: { businessKind: 'warehouse' },
        },
        select: { settings: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    if (!sibling) return undefined;
    const tax = (sibling.settings as { tax?: { pricesIncludeTax?: unknown } })
      ?.tax;
    return tax?.pricesIncludeTax === true;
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
    await this.assertHqWritable(franchiseId, userId);

    // RX-35 (franchise-plan §2.2 step 4, CAT-8): the outlet is created
    // linked to the brand, never copied from another outlet, so nothing on
    // the never-copy list (GSTIN and tax registration, invoice series and FY
    // counters, gateway credentials, team, customers, devices, orders) can
    // reach it from a sibling: it starts with what the DTO says and nothing
    // else. The franchise audit row commits with it. The one thing it takes
    // from the brand is a pricing convention, not a registration: whether
    // prices include GST (QA ONB-4), so the shared brand catalog doesn't
    // sell at ₹1,599 here and ₹1,886.82 at a sibling.
    const brandPricesIncludeTax = await this.brandPricesIncludeTax(
      franchiseId,
      dto.type,
      dto.settings?.currency,
    );
    const business = await this.businessService.create(dto, userId, {
      franchiseId,
      configSource: 'hybrid',
      ...(brandPricesIncludeTax !== undefined && {
        pricesIncludeTax: brandPricesIncludeTax,
      }),
      inTx: (tx, biz) =>
        recordFranchiseAudit(tx, {
          franchiseId,
          actorUserId: userId,
          action: 'franchise.outlet_created',
          targetType: 'outlet',
          targetId: biz.id,
          businessId: biz.id,
          details: {
            relation: 'company',
            hqAccess: 'manager',
            // RX-08: a warehouse is created here only.
            ...(dto.businessKind === 'warehouse' && {
              businessKind: 'warehouse',
            }),
          },
        }),
    });
    // LOC-1: the new outlet's catalog head (empty) at a revision whose price
    // book carries the brand catalog, so it sells brand items at once.
    // The business already exists: a failed bump must not fail the call
    // (a retry would create a second outlet). Until the next catalog write
    // or bump the outlet just has no menu head (nothing to sell); its first
    // write records an effective price book anyway.
    try {
      const revision = await this.bumpAfterJoin(business.id, franchiseId);
      this.emitMembershipCatalogChanged([
        { businessId: business.id, revision },
      ]);
    } catch (e) {
      this.logger.warn(
        `Catalog revision bump for new outlet ${business.id} failed: ${(e as Error).message}`,
      );
    }

    await invalidateBusinessAccess(this.cacheManager, this.prisma, business.id);
    this.logger.log(
      `Business ${business.id} created under franchise ${franchiseId}`,
    );
    return withoutSecrets(business);
  }

  async removeBusiness(
    franchiseId: string,
    businessId: string,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);

    const business = await this.prisma.business.findFirst({
      where: { id: businessId, franchiseId },
    });

    if (!business) {
      throw new NotFoundException('Business not found in this franchise');
    }
    // RX-08: a warehouse exists only inside the brand it supplies (also
    // re-checked in unlinkOutletInTx, for the outlet-side leave).
    if (isWarehouse(business.businessKind)) throw warehouseStaysInBrand();

    // LOC-1: the brand catalog leaves the outlet's effective catalog; the
    // unlink and the revision bump commit together.
    const revision = await this.prisma.$transaction(
      (tx) =>
        this.unlinkOutletInTx(tx, {
          franchiseId,
          businessId,
          actorUserId: userId,
          franchiseAction: 'franchise.outlet_removed',
          reason: 'removed_by_hq',
        }),
      MEMBERSHIP_TX,
    );
    this.emitMembershipCatalogChanged([{ businessId, revision }]);

    // The franchise's members lose fallback access to this location. The
    // business no longer points at the franchise, so name it explicitly.
    await invalidateBusinessAccess(this.cacheManager, this.prisma, businessId, {
      franchiseIds: [franchiseId],
    });

    this.logger.log(
      `Business ${businessId} removed from franchise ${franchiseId}`,
    );
  }

  /**
   * RX-35: an outlet joins the franchise, inside the caller's transaction
   * (shared by "add my business" and a franchisee's join code). Brand catalog
   * locked first (LOC-1 lock order); the join is conditional on "still in no
   * franchise", so a concurrent join elsewhere is never overwritten
   * (`OUTLET_IN_FRANCHISE`); an earlier membership's area scope never comes
   * back; audited on both sides; the outlet's catalog revision is bumped (the
   * brand catalog enters its effective catalog). The caller drops the access
   * cache and emits `catalog:changed` after commit.
   */
  async linkOutletInTx(
    tx: Prisma.TransactionClient,
    input: {
      franchiseId: string;
      businessId: string;
      actorUserId: string;
      relation: 'company' | 'franchisee';
      hqAccess: 'manager' | 'console';
      configSource: string;
      franchiseAction: string;
      /** The owner the caller checked; the join is refused if it moved. */
      expectedOwnerId: string;
      targetId?: string;
      details?: Record<string, unknown>;
    },
  ) {
    const { franchiseId, businessId } = input;
    await this.catalog?.lockBrandCatalogsInTx(tx, [franchiseId]);
    // After the catalog lock (franchise delete's order): a brand being
    // deleted takes these locks first and unlinks every outlet it finds, so
    // a join waiting behind it sees `deleted` here and is refused.
    const brand = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM franchises WHERE id = ${franchiseId} FOR SHARE`;
    if (brand[0]?.status !== 'active') {
      throw new ForbiddenException({
        code: 'FRANCHISE_INACTIVE',
        message: 'This franchise is not active.',
      });
    }
    // Re-checked at write time: still the owner the caller checked, still a
    // live business, still in no franchise.
    const moved = await tx.business.updateMany({
      where: {
        id: businessId,
        franchiseId: null,
        ownerId: input.expectedOwnerId,
        status: { notIn: ['deleted', 'suspended'] },
        closingRequestedAt: null,
        // RX-08: a warehouse is never linked as a franchisee (it is always in
        // its brand anyway, so this is belt and braces).
        ...(input.relation === 'franchisee' && { businessKind: 'store' }),
      },
      data: {
        franchiseId,
        configSource: input.configSource,
        franchiseRelation: input.relation,
        hqAccess: input.hqAccess,
        franchiseJoinedAt: new Date(),
      },
    });
    if (moved.count !== 1) {
      throw new ConflictException({
        code: 'OUTLET_IN_FRANCHISE',
        message: 'Business is already part of a franchise',
      });
    }
    await joinedOutletScopeInTx(tx, businessId);
    const row = await tx.business.findUniqueOrThrow({
      where: { id: businessId },
    });
    // RX-34: audited on both sides (franchise-plan §2.2 step 2, §4).
    await recordFranchiseAudit(tx, {
      franchiseId,
      actorUserId: input.actorUserId,
      action: input.franchiseAction,
      targetType: 'outlet',
      targetId: input.targetId ?? businessId,
      businessId,
      details: {
        relation: row.franchiseRelation,
        hqAccess: row.hqAccess,
        configSource: row.configSource,
        ...(input.details ?? {}),
      },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId: input.actorUserId,
        action: 'franchise.outlet_linked',
        resource: 'business',
        resourceId: businessId,
        details: {
          franchiseId,
          relation: row.franchiseRelation,
          hqAccess: row.hqAccess,
        },
      },
      select: { id: true },
    });
    return {
      row,
      revision: await this.catalog?.bumpRevisionInTx(tx, businessId),
    };
  }

  /**
   * RX-35: an outlet leaves the franchise, inside the caller's transaction
   * (HQ "remove" and the outlet owner's "leave"). Conditional on "still in
   * this franchise", so an owner of franchise X can never unlink an outlet
   * that moved to Y; its area scopes and any pending transfer go; audited on
   * both sides; the brand catalog (and the outlet's overrides of it) leaves
   * its effective catalog with a revision bump. The caller drops the access
   * cache (naming the franchise, which the row no longer points at).
   */
  async unlinkOutletInTx(
    tx: Prisma.TransactionClient,
    input: {
      franchiseId: string;
      businessId: string;
      actorUserId: string;
      franchiseAction: string;
      reason: 'removed_by_hq' | 'left';
      /** An outlet-side leave: refused if the owner moved meanwhile. */
      expectedOwnerId?: string;
    },
  ): Promise<number | undefined> {
    const { franchiseId, businessId } = input;
    await this.catalog?.lockBrandCatalogsInTx(tx, [franchiseId]);
    // RX-08: a warehouse never leaves (nor is removed from) its brand.
    const kind = await tx.business.findUnique({
      where: { id: businessId },
      select: { businessKind: true },
    });
    if (isWarehouse(kind?.businessKind)) throw warehouseStaysInBrand();
    const left = await tx.business.updateMany({
      where: {
        id: businessId,
        franchiseId,
        ...(input.expectedOwnerId ? { ownerId: input.expectedOwnerId } : {}),
      },
      data: { franchiseId: null, configSource: 'local', ...NOT_IN_FRANCHISE },
    });
    if (left.count !== 1) {
      throw new NotFoundException('Business not found in this franchise');
    }
    // RX-34: no area manager keeps a scope on an outlet that left.
    await tx.franchiseUserOutlet.deleteMany({
      where: { franchiseId, businessId },
    });
    // RX-35: nor can a transfer started inside the brand still be accepted.
    await tx.franchiseInvite.updateMany({
      where: { franchiseId, businessId, kind: 'transfer', status: 'pending' },
      data: { status: 'revoked' },
    });
    await recordFranchiseAudit(tx, {
      franchiseId,
      actorUserId: input.actorUserId,
      action: input.franchiseAction,
      targetType: 'outlet',
      targetId: businessId,
      businessId,
      details: { reason: input.reason },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId: input.actorUserId,
        action: 'franchise.outlet_unlinked',
        resource: 'business',
        resourceId: businessId,
        details: { franchiseId, reason: input.reason },
      },
      select: { id: true },
    });
    await this.catalog?.clearBrandOverridesInTx(tx, businessId, franchiseId);
    return this.catalog?.bumpRevisionInTx(tx, businessId);
  }

  /** LOC-1: brand catalog locked, then the outlet's revision bumped. */
  private async bumpAfterJoin(
    businessId: string,
    franchiseId: string,
  ): Promise<number | undefined> {
    const catalog = this.catalog;
    if (!catalog) return undefined;
    return this.prisma.$transaction(async (tx) => {
      await catalog.lockBrandCatalogsInTx(tx, [franchiseId]);
      return catalog.bumpRevisionInTx(tx, businessId);
    }, MEMBERSHIP_TX);
  }

  async getBusinesses(franchiseId: string, userId: string) {
    // RX-34: the caller's HQ scope (an area manager sees its own outlets).
    const scope = await hqScope(this.prisma, franchiseId, userId);
    if (!scope.ids.length) return [];

    const businesses = await this.prisma.business.findMany({
      where: { id: { in: scope.ids }, franchiseId, status: { not: 'deleted' } },
      orderBy: { createdAt: 'desc' },
    });
    // Every franchise member reads this: never the gateway secrets. RX-36:
    // each outlet says whether it is on Enterprise (HQ reports it) or not.
    return businesses.map((b) => {
      const o = scope.byId.get(b.id);
      return {
        ...withoutSecrets(b),
        coverage: o?.coverage ?? 'uncovered',
        coverageGraceUntil: o?.graceUntil ?? null,
      };
    });
  }

  // ==================== Staff Management ====================

  /**
   * RX-42: the HQ roster as the caller may see it (`visibleRoster`): owners
   * get everyone with emails; viewers every active member, no one else's
   * email; an area manager only itself, the owners and the area managers
   * that share one of its outlets, with outlets cut to its own scope.
   */
  async getStaff(franchiseId: string, userId: string): Promise<HqMember[]> {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );
    const [{ rows, outletNames }, franchise] = await Promise.all([
      loadRoster(this.prisma, franchiseId),
      this.prisma.franchise.findUnique({
        where: { id: franchiseId },
        select: { ownerId: true },
      }),
    ]);
    return visibleRoster(rows, userId, franchise?.ownerId ?? null, outletNames);
  }

  async inviteStaff(
    franchiseId: string,
    dto: InviteFranchiseUserDto,
    userId: string,
  ) {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);
    this.assertGrantableRole(dto.role);
    await this.assertHqWritable(franchiseId, userId);
    // B1 (PRD 17 FRN-FR-29): a franchise owner is FRANCHISE_OWNER at every
    // outlet, so only the founder may make one, never a co-owner.
    if (dto.role === USER_ROLES.FRANCHISE_OWNER) {
      await this.assertFoundingOwner(
        franchiseId,
        userId,
        'invite another franchise owner',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (!user) {
      // RX-42: never echo the address back (the invite flow, `POST
      // :id/invites`, is the one that says nothing about accounts).
      throw new NotFoundException('No Luna account uses that address.');
    }

    const existing = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId: user.id } },
    });

    if (existing) {
      throw new ConflictException('User is already a member of this franchise');
    }

    let scope: string[] = [];
    const franchiseUser = await this.prisma.$transaction(async (tx) => {
      // RX-34: an area manager's outlets, checked (and share-locked against
      // a concurrent leave) inside the transaction that writes them.
      scope =
        dto.role === 'area_manager'
          ? await this.lockOutletsInFranchise(tx, franchiseId, dto.businessIds)
          : [];
      const fu = await tx.franchiseUser.create({
        data: {
          franchiseId,
          userId: user.id,
          role: dto.role,
          status: 'active',
          // An owner holds the full role; a custom list on an owner row is
          // ignored by getEffectivePermissions and only misleads (M2).
          permissions:
            dto.role === USER_ROLES.FRANCHISE_OWNER
              ? []
              : dto.permissions || [],
        },
        include: {
          user: {
            select: { id: true, name: true, email: true, image: true },
          },
        },
      });
      if (scope.length) {
        await tx.franchiseUserOutlet.createMany({
          data: scope.map((businessId) => ({
            franchiseId,
            franchiseUserId: fu.id,
            businessId,
          })),
          skipDuplicates: true,
        });
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.member_added',
        targetType: 'member',
        targetId: user.id,
        details: { role: dto.role, outlets: scope },
      });
      return fu;
    });

    await invalidateFranchiseAccess(
      this.cacheManager,
      this.prisma,
      franchiseId,
      {
        userIds: [user.id],
      },
    );
    this.logger.log(
      `User ${user.id} invited to franchise ${franchiseId} as ${dto.role}`,
    );
    return { ...franchiseUser, role: readFranchiseRole(franchiseUser.role) };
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
    // RX-36: a role change or a (re)activation is an HQ write; deactivating
    // a member is an exit and always allowed.
    if (
      dto.role !== undefined ||
      dto.permissions !== undefined ||
      dto.status === 'active'
    ) {
      await this.assertHqWritable(franchiseId, userId);
    }

    // Co-owners are manageable — the old rule ("cannot modify another
    // franchise owner") made an invited co-owner permanent — but only by the
    // founding owner, and the founding owner and the last active owner can
    // never be demoted or deactivated (IDT-14, L7).
    const demotes =
      dto.role !== undefined && dto.role !== USER_ROLES.FRANCHISE_OWNER;
    const deactivates = dto.status !== undefined && dto.status !== 'active';
    if (demotes || deactivates) {
      await this.assertMayRemoveOwnership(
        franchiseId,
        franchiseUser,
        userId,
        demotes ? 'demote' : 'deactivate',
      );
    }

    if (dto.role !== undefined) this.assertGrantableRole(dto.role);
    // B1: promoting to owner, or reactivating an inactive owner (which grants
    // ownership again), is the founder's call only.
    const promotes =
      dto.role === USER_ROLES.FRANCHISE_OWNER &&
      franchiseUser.role !== USER_ROLES.FRANCHISE_OWNER;
    const reactivatesOwner =
      dto.status === 'active' &&
      franchiseUser.status !== 'active' &&
      (dto.role ?? franchiseUser.role) === USER_ROLES.FRANCHISE_OWNER;
    if (promotes || reactivatesOwner) {
      await this.assertFoundingOwner(
        franchiseId,
        userId,
        promotes
          ? 'promote a member to franchise owner'
          : 'reactivate a franchise owner',
      );
    }

    const becomesOwner =
      (dto.role ?? franchiseUser.role) === USER_ROLES.FRANCHISE_OWNER;

    const updateData: Record<string, unknown> = {};
    if (dto.role !== undefined) updateData.role = dto.role;
    if (dto.permissions !== undefined) updateData.permissions = dto.permissions;
    if (dto.status !== undefined) updateData.status = dto.status;
    // Promotion to (or editing) an owner clears the list: owners hold the full
    // role and a leftover list from a previous role must not cap them (M2).
    if (becomesOwner) updateData.permissions = [];

    const leavesArea =
      franchiseUser.role === 'area_manager' &&
      dto.role !== undefined &&
      dto.role !== 'area_manager';
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.franchiseUser.update({
        where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
        data: updateData,
        include: {
          user: {
            select: { id: true, name: true, email: true, image: true },
          },
        },
      });
      // RX-34: an area scope means nothing on another role; it goes.
      if (leavesArea) {
        await tx.franchiseUserOutlet.deleteMany({
          where: { franchiseId, franchiseUserId: franchiseUser.id },
        });
      }
      // RX-42: an owner who stops being one (demoted or suspended) takes
      // their open HQ invites with them.
      if (
        franchiseUser.role === USER_ROLES.FRANCHISE_OWNER &&
        (demotes || deactivates)
      ) {
        await revokeInvitesBy(tx, franchiseId, targetUserId);
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.member_updated',
        targetType: 'member',
        targetId: targetUserId,
        details: {
          fields: Object.keys(updateData),
          ...(dto.role !== undefined
            ? { role: dto.role, previousRole: franchiseUser.role }
            : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
      });
      return row;
    });

    await invalidateFranchiseAccess(
      this.cacheManager,
      this.prisma,
      franchiseId,
      {
        userIds: [targetUserId],
      },
    );
    return { ...updated, role: readFranchiseRole(updated.role) };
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

    // A co-owner can be removed by the founding owner; the founding owner and
    // the last active owner cannot be (IDT-14, L7).
    await this.assertMayRemoveOwnership(
      franchiseId,
      franchiseUser,
      userId,
      'remove',
    );

    await this.prisma.$transaction(async (tx) => {
      // Its area scope rows go by cascade (franchise_user_outlets FK).
      await tx.franchiseUser.delete({
        where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
      });
      // RX-42: and so do the open HQ invites they sent.
      await revokeInvitesBy(tx, franchiseId, targetUserId);
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.member_removed',
        targetType: 'member',
        targetId: targetUserId,
        details: { role: franchiseUser.role },
      });
    });

    await invalidateFranchiseAccess(
      this.cacheManager,
      this.prisma,
      franchiseId,
      {
        userIds: [targetUserId],
      },
    );

    this.logger.log(
      `User ${targetUserId} removed from franchise ${franchiseId}`,
    );
  }

  /**
   * RX-34: replace an area manager's outlet scope (franchise-plan §2.7).
   * Owner only; the target must be an `area_manager`, and every outlet must
   * be in this franchise and not deleted (400 FRANCHISE_OUTLET_SCOPE_INVALID
   * otherwise, naming none of them). The member gains MANAGER at the added
   * outlets (subject to a franchisee outlet's `hq_access`) and loses it at
   * the removed ones, so both sets' access caches are dropped.
   */
  async setStaffOutlets(
    franchiseId: string,
    targetUserId: string,
    businessIds: readonly string[],
    userId: string,
  ): Promise<{ userId: string; businessIds: string[] }> {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    // RX-36: narrowing a scope to nothing is an exit; anything else writes.
    if (businessIds.length > 0) {
      await this.assertHqWritable(franchiseId, userId);
    }
    const member = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId: targetUserId } },
      select: { id: true, role: true },
    });
    if (!member) {
      throw new NotFoundException('Staff member not found in this franchise');
    }
    const notArea = () =>
      new BadRequestException({
        code: 'FRANCHISE_OUTLET_SCOPE_INVALID',
        message: 'Only an area manager has an outlet scope.',
      });
    if (member.role !== 'area_manager') throw notArea();

    let wanted: string[] = [];
    const before = await this.prisma.$transaction(async (tx) => {
      // Re-checked under locks: the member is still an area manager (its row
      // share-locked against a concurrent role change) and every outlet is
      // still in the franchise (share-locked against a concurrent leave), so
      // no scope row can outlive either.
      const still = await tx.$queryRaw<Array<{ role: string }>>`
        SELECT role FROM franchise_users
         WHERE id = ${member.id} AND franchise_id = ${franchiseId}
           AND status = 'active'
         FOR SHARE`;
      if (still[0]?.role !== 'area_manager') throw notArea();
      wanted = await this.lockOutletsInFranchise(tx, franchiseId, businessIds);
      const current = await tx.franchiseUserOutlet.findMany({
        where: { franchiseId, franchiseUserId: member.id },
        select: { businessId: true },
      });
      const had = current.map((r) => r.businessId);
      await tx.franchiseUserOutlet.deleteMany({
        where: {
          franchiseId,
          franchiseUserId: member.id,
          businessId: { notIn: wanted },
        },
      });
      if (wanted.length) {
        await tx.franchiseUserOutlet.createMany({
          data: wanted.map((businessId) => ({
            franchiseId,
            franchiseUserId: member.id,
            businessId,
          })),
          skipDuplicates: true,
        });
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.member_scope_changed',
        targetType: 'member',
        targetId: targetUserId,
        details: {
          added: wanted.filter((id) => !had.includes(id)),
          removed: had.filter((id) => !wanted.includes(id)),
        },
      });
      return had;
    });

    await invalidateFranchiseAccess(
      this.cacheManager,
      this.prisma,
      franchiseId,
      {
        userIds: [targetUserId],
        businessIds: [...new Set([...before, ...wanted])],
      },
    );
    return { userId: targetUserId, businessIds: wanted };
  }

  /**
   * The given outlet ids, de-duplicated and sorted, after checking (inside
   * the caller's transaction) that each is a live outlet of this franchise,
   * share-locking those rows so a concurrent leave (`removeBusiness`,
   * `delete`, which update them) waits for this transaction and then deletes
   * the scope rows it wrote (400 FRANCHISE_OUTLET_SCOPE_INVALID otherwise).
   */
  async lockOutletsInFranchise(
    tx: Prisma.TransactionClient,
    franchiseId: string,
    businessIds: readonly string[] | undefined,
  ): Promise<string[]> {
    const ids = [...new Set(businessIds ?? [])];
    if (!ids.length) return [];
    const found = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM businesses
       WHERE id = ANY(${ids}::text[])
         AND franchise_id = ${franchiseId}
         AND status <> 'deleted'
       FOR SHARE`;
    if (found.length !== ids.length) {
      throw new BadRequestException({
        code: 'FRANCHISE_OUTLET_SCOPE_INVALID',
        message: 'Every outlet in an area must belong to this franchise.',
      });
    }
    return ids.sort();
  }

  // ==================== Analytics ====================

  /** The HQ sales reader (`hq-sales.ts`): B4 sales on each outlet's clock. */
  private get hqSales(): HqSalesReader {
    return new HqSalesReader(this.prisma);
  }

  /**
   * Franchise sales (B4) per outlet and per currency, never summed across
   * currencies; see `HqSalesReader.getAggregatedAnalytics`.
   */
  getAggregatedAnalytics(
    franchiseId: string,
    userId: string,
    query: AnalyticsRangeQuery = {},
    now: Date = new Date(),
  ): Promise<FranchiseAnalyticsDto> {
    return this.hqSales.getAggregatedAnalytics(franchiseId, userId, query, now);
  }

  /** Outlets compared (B4); see `HqSalesReader.getLocationComparison`. */
  getLocationComparison(
    franchiseId: string,
    userId: string,
    query: AnalyticsRangeQuery & { compare?: CompareMode } = {},
    now: Date = new Date(),
  ): Promise<FranchiseCompareDto> {
    return this.hqSales.getLocationComparison(franchiseId, userId, query, now);
  }

  // ==================== Settings & Config ====================

  /**
   * B3: pushing brand settings to outlets is off until the central menu (F7):
   * it overwrote outlet tax, currency, timezone and invoice keys from
   * unvalidated JSON. Brand defaults are stored through `PATCH /franchise/:id`
   * with the allowlisted `FranchiseSettingsDto`.
   */
  async updateSettings(
    franchiseId: string,
    _settings: unknown,
    userId: string,
  ): Promise<never> {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);
    throw featureUnavailable('franchise_settings');
  }

  /**
   * Deprecated (CAT-8b): the old menu template is gone; the brand catalog
   * (`/franchise/:id/catalog`) replaces it. Kept as a thin alias of
   * `linkOutletsToBrand` for every outlet: any body is ignored (never
   * written anywhere, so B2 can't come back).
   */
  async updateMenuTemplate(
    franchiseId: string,
    _template: unknown,
    userId: string,
  ): Promise<BrandLinkResult> {
    return this.linkOutletsToBrand(franchiseId, userId);
  }

  // ==================== Audit Trail ====================

  /**
   * The HQ activity view (B5): an allowlist of fields per row (when, which
   * outlet, action, resource, resource id, actor id and name), never
   * `details`, IP, user agent or an email. Scoped to the franchise's outlets;
   * a `businessId` filter outside them returns nothing.
   *
   * RX-34: each outlet's history only from its `visibleFrom` (ML-1: the join,
   * or its first day for the franchise owner's own outlet), and
   * only the outlets in the caller's HQ scope (`hqScope`).
   */
  async getAuditTrail(
    franchiseId: string,
    userId: string,
    options: {
      limit?: number;
      offset?: number;
      businessId?: string;
      resource?: string;
      action?: string;
    } = {},
  ): Promise<FranchiseAuditTrailResponseDto> {
    // RX-34: the caller's HQ scope; each outlet's history only from the
    // moment it joined (B5: never before it).
    const hq = await hqScope(this.prisma, franchiseId, userId, {
      businessIds: options.businessId ? [options.businessId] : undefined,
    });
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 100);
    const offset = Math.min(
      Math.max(Math.trunc(options.offset ?? 0), 0),
      10_000,
    );

    const businessNameMap = new Map(
      hq.outlets.map((b) => [b.businessId, b.name]),
    );
    const scope = hq.outlets;
    // Operational resources only: guest activity (customers, privacy
    // requests, reservations, loyalty, reviews…) never reaches HQ, not even
    // as an id and a timestamp (plan §2.2: "never guest data").
    const resources = options.resource
      ? HQ_AUDIT_RESOURCES.filter((r) => r === options.resource)
      : [...HQ_AUDIT_RESOURCES];
    if (!scope.length || !resources.length) {
      return { logs: [], total: 0, limit, offset };
    }

    const where: Prisma.AuditLogWhereInput = {
      OR: scope.map((o) => ({
        businessId: o.businessId,
        createdAt: { gte: o.visibleFrom },
      })),
      resource: { in: resources },
      ...(options.action ? { action: options.action } : {}),
    };
    // Franchise-wide by design, after the membership check above: an MCP
    // session runs inside one business's tenant scope.
    const [logs, total] = await TenantContext.runCrossTenant(() =>
      Promise.all([
        this.prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit,
          skip: offset,
          select: {
            id: true,
            createdAt: true,
            businessId: true,
            action: true,
            resource: true,
            resourceId: true,
            user: { select: { id: true, name: true } },
          },
        }),
        this.prisma.auditLog.count({ where }),
      ]),
    );

    return {
      logs: logs.map((log) => ({
        id: log.id,
        createdAt: log.createdAt.toISOString(),
        businessId: log.businessId,
        businessName: businessNameMap.get(log.businessId) ?? 'Unknown',
        action: log.action,
        resource: log.resource,
        resourceId: log.resourceId ?? null,
        actor: log.user ? { id: log.user.id, name: log.user.name } : null,
      })),
      total,
      limit,
      offset,
    };
  }

  // ==================== Menu Sync ====================

  /**
   * Deprecated (CAT-8b): `sync-menu` now means "link the outlets to the brand
   * catalog" (`linkOutletsToBrand`). The old sync overwrote each outlet's
   * whole MenuData with the unvalidated template, replacing the item ids that
   * orders, recipes and `sales_daily_items` refer to (B2); nothing is copied
   * any more.
   */
  async pushMenuToLocations(
    franchiseId: string,
    userId: string,
    locationIds?: readonly string[],
  ): Promise<BrandLinkResult> {
    return this.linkOutletsToBrand(franchiseId, userId, locationIds);
  }

  /**
   * CAT-8b "link to brand" (franchise-plan F3/F7 as shared rows): every
   * member outlet already reads the brand catalog (own ∪ brand, LOC-1), so
   * linking copies nothing and writes no catalog row. It checks the brand
   * catalog exists, then (brand row locked, then the outlets' heads in id
   * order, §3.5) bumps each named member outlet's catalog revision (change
   * feed + the price book of its effective menu) so every device refetches
   * a menu carrying the brand items, and reports which outlets get the brand
   * (same currency). `locationIds` are re-scoped to the franchise: an id
   * outside it is ignored. Founding/HQ owner only.
   */
  async linkOutletsToBrand(
    franchiseId: string,
    userId: string,
    locationIds?: readonly string[],
  ): Promise<BrandLinkResult> {
    await this.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.assertHqWritable(franchiseId, userId);
    const catalog = this.catalog;
    if (!catalog) throw featureUnavailable('franchise_menu');
    const only = locationIds?.length ? [...new Set(locationIds)] : null;
    const outlets = await this.prisma.$transaction(async (tx) => {
      const locked = await catalog.lockBrandCatalogsInTx(tx, [franchiseId]);
      if (!locked.length) {
        throw new NotFoundException(
          'This brand has no menu yet. Create the brand menu first.',
        );
      }
      const rows = await tx.$queryRaw<
        Array<{ id: string; linked: boolean }>
      >`SELECT b.id, (b.currency = c.currency) AS linked
          FROM businesses b
          JOIN catalogs c ON c.franchise_id = b.franchise_id
         WHERE b.franchise_id = ${franchiseId}
           AND b.status <> 'deleted'
           AND (${only === null} OR b.id = ANY(${only ?? []}::text[]))
         ORDER BY b.id`;
      const out: BrandLinkResult['outlets'] = [];
      for (const r of rows) {
        out.push({
          businessId: r.id,
          revision: await catalog.bumpRevisionInTx(tx, r.id),
          linked: r.linked,
        });
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.brand_linked',
        targetType: 'brand_catalog',
        targetId: franchiseId,
        details: {
          outlets: out.filter((o) => o.linked).map((o) => o.businessId),
        },
      });
      return out;
    }, BRAND_LINK_TX);
    this.emitMembershipCatalogChanged(outlets);
    return {
      deprecated: true,
      message:
        'Outlets read the brand menu directly; nothing was copied. Use /franchise/:id/catalog to edit the brand menu.',
      outlets,
    };
  }

  /** B3: off until F7 (see `updateSettings`). */
  async syncSettingsToLocations(
    franchiseId: string,
    userId: string,
  ): Promise<never> {
    await this.validateFranchiseAccess(userId, franchiseId, [
      'franchise_owner',
    ]);
    throw featureUnavailable('franchise_settings');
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
    if (!(await this.isFranchiseActive(franchiseId))) return false;
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });
    return !!fu;
  }

  /**
   * The caller's role for reading a franchise's own record (`GET
   * /franchise/:id`, `/franchise/slug/:slug`), or a coded 403.
   *
   * BE-33: a suspended franchise grants nothing (M1), which also locked its
   * founding owner out of the one route that can reactivate it. The founding
   * owner (`Franchise.ownerId`, with an active membership) may still read a
   * suspended franchise, so the console can show its status and the
   * reactivate action. Other members get `FRANCHISE_INACTIVE` with the status;
   * non-members get `FRANCHISE_ACCESS_DENIED` and learn nothing about it.
   */
  async resolveReadAccess(
    userId: string,
    franchise: { id: string; ownerId: string; status: string },
  ): Promise<string> {
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId: franchise.id, status: 'active' },
      select: { role: true },
    });
    if (!fu) {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message: 'You do not have access to this franchise',
      });
    }
    if (franchise.status === 'active') return readFranchiseRole(fu.role);
    if (franchise.status === 'suspended' && franchise.ownerId === userId) {
      return readFranchiseRole(fu.role);
    }
    throw new ForbiddenException({
      code: 'FRANCHISE_INACTIVE',
      message:
        franchise.status === 'suspended'
          ? 'This franchise is suspended. Only its founding owner can reactivate it.'
          : 'This franchise is not active.',
      details: { status: franchise.status },
    });
  }

  async getUserRole(
    userId: string,
    franchiseId: string,
  ): Promise<string | null> {
    if (!(await this.isFranchiseActive(franchiseId))) return null;
    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });
    return fu ? readFranchiseRole(fu.role) : null;
  }

  private async isFranchiseActive(franchiseId: string): Promise<boolean> {
    const franchise = await this.prisma.franchise.findUnique({
      where: { id: franchiseId },
      select: { status: true },
    });
    return franchise?.status === 'active';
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
    opts: { allowSuspended?: boolean } = {},
  ): Promise<string> {
    // M1: a suspended or deleted franchise grants nothing. `allowSuspended` is
    // used only by `update`, so an owner can reactivate a suspended franchise.
    const franchise = await this.prisma.franchise.findUnique({
      where: { id: franchiseId },
      select: { status: true },
    });
    const usable =
      franchise?.status === 'active' ||
      (opts.allowSuspended === true && franchise?.status === 'suspended');
    if (!usable) {
      throw new ForbiddenException({
        code: 'FRANCHISE_INACTIVE',
        message: 'This franchise is not active.',
      });
    }

    const fu = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId, status: 'active' },
    });

    if (!fu) {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message: 'You do not have access to this franchise',
      });
    }

    if (!allowedRoles.includes(fu.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'You do not have permission to perform this action',
        details: { requiredRoles: allowedRoles },
      });
    }
    return fu.role;
  }

  /**
   * B10: `manager` is retired; `franchise_owner`, `viewer` and (RX-34)
   * `area_manager` are granted.
   */
  private assertGrantableRole(role: string): void {
    if (
      role !== USER_ROLES.FRANCHISE_OWNER &&
      role !== 'viewer' &&
      role !== 'area_manager'
    ) {
      throw new BadRequestException(
        'Franchise members are franchise owners, area managers or viewers. The manager role is retired.',
      );
    }
  }

  private async generateSlug(name: string): Promise<string> {
    // RX-38: a name with no Latin letters or digits ("चाय घर") gave an empty
    // slug, and a few slugs are web routes beside `/franchise/<slug>`
    // (`/franchise/new` is the create wizard).
    const cleaned = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const baseSlug = !cleaned
      ? 'brand'
      : RESERVED_BRAND_SLUGS.has(cleaned)
        ? `${cleaned}-brand`
        : cleaned;

    let slug = baseSlug;
    let counter = 1;

    while (await this.prisma.franchise.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  }

  /** A free, non-reserved slug from the name (`generateBusinessSlug`). */
  private generateBusinessSlug(name: string): Promise<string> {
    return generateBusinessSlug(this.prisma, name);
  }
}
