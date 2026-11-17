import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'http';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { outletCoverage, transferBusinessOwnership } from 'src/lib/billing';
import {
  OUTLET_BRAND_SELECT,
  consentLists,
  outletHqView,
  saveHistoryChoiceInTx,
} from './outlet-history';
import { invalidateBusinessAccess } from 'src/lib/common/utils';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  FRANCHISE_ROLES,
  JOIN_CODE_MAX_ATTEMPTS,
  JOIN_CODE_TTL_MS,
  assertOutletEligible,
  formatJoinCode,
  generateJoinCode,
  hashJoinCode,
  normalizeJoinCode,
  outletEligible,
  recordFranchiseAudit,
} from 'src/lib/franchise';
import { PrismaService } from 'src/modules/prisma';
import {
  BILLING_GATEWAY,
  BillingNoticeService,
  SubscriptionService,
  type BillingGateway,
} from 'src/modules/subscription';
import type {
  AcceptJoinCodeDto,
  AcceptTransferDto,
  HqAccessLevel,
  JoinCodeCreatedDto,
  JoinCodeRowDto,
  JoinConsentDto,
  OutletBrandDto,
  SetOutletHistoryDto,
  OutletJoinedDto,
  TransferAcceptedDto,
  TransferConsentDto,
  TransferStartedDto,
} from './dto/outlet-lifecycle.dto';
import { FranchiseService, warehouseStaysInBrand } from './franchise.service';
import { isWarehouse } from '@ocopus/domain';

/** Open (pending, unexpired) join codes one brand may hold at once. */
export const MAX_OPEN_JOIN_CODES = 50;

// What HQ reads at an outlet (moved to `outlet-history.ts` with ML-1).
export { HQ_SEES, HQ_NEVER_SEES, HQ_MANAGER_EXTRA } from './outlet-history';

type TwoFactorApi = {
  verifyTOTP(opts: {
    body: { code: string };
    headers: Headers;
  }): Promise<unknown>;
  verifyBackupCode(opts: {
    body: { code: string };
    headers: Headers;
  }): Promise<unknown>;
};

const JOIN_CODE_INVALID = () =>
  new BadRequestException({
    code: 'FRANCHISE_JOIN_CODE_INVALID',
    message:
      "That code doesn't work. Check it with the brand, or ask them for a new one.",
  });
const TRANSFER_INVALID = () =>
  new BadRequestException({
    code: 'OUTLET_TRANSFER_INVALID',
    message:
      "That transfer code doesn't work for this account. Ask the owner for a new one.",
  });

/**
 * RX-35 "F3 outlet lifecycle" (retail-erp-plan §6 lane B; franchise-plan
 * §2.2 steps 1, 3, 6, 7 and §4).
 *
 * - **Join codes** (HQ owners): 8 characters, keyed hash only, single use,
 *   7 days, at most 50 open per brand. A code always brings a business in as
 *   a *franchisee*: HQ never becomes FRANCHISE_OWNER of a business someone
 *   else owns (company outlets come in through "add my business").
 * - **Join** (the business's own owner): a consent screen that says exactly
 *   what HQ will and won't see, the owner's pick of `hq_access`
 *   (console | manager), two-step verification when the owner has it on.
 *   HQ sees nothing at the outlet from before `franchise_joined_at`
 *   (ML-1: unless the brand owner joins their own store, which HQ reads
 *   from its first day; the owner can turn that off, `setHistory`).
 * - **HQ access / leave** (the outlet's own owner): leaving unlinks at once,
 *   drops the brand catalog (revision bump) and every cached access entry of
 *   the brand's members.
 * - **Ownership transfer** (owner → a named account, accepted with a code):
 *   the shared `transferBusinessOwnership` (§3.6 billing rule); the new
 *   relation follows the new owner (a brand owner → company, anyone else →
 *   franchisee with the access they choose); the previous owner is removed
 *   unless the new owner keeps them as a manager.
 *
 * Every lifecycle event writes a `franchise_audit_logs` row and a tenant
 * `audit_logs` row on the outlet (ids and enums only). Errors never name
 * another owner's business or brand: a bad code is one answer for all.
 */
@Injectable()
export class OutletLifecycleService {
  private readonly logger = new Logger(OutletLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly franchises: FranchiseService,
    private readonly subscriptions: SubscriptionService,
    @Optional()
    private readonly betterAuth?: BetterAuthService<AuthConfig>,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
    @Optional() private readonly events?: EventEmitter2,
    @Optional()
    @Inject(BILLING_GATEWAY)
    private readonly gateway?: BillingGateway,
    // RX-36: the §3.6 "choose a plan" notice to the new owner.
    @Optional() private readonly notices?: BillingNoticeService,
  ) {}

  // ==================== HQ: join codes ====================

  async createJoinCode(
    franchiseId: string,
    userId: string,
    opts: { hqAccess?: HqAccessLevel } = {},
    now = new Date(),
  ): Promise<JoinCodeCreatedDto> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    // RX-36 + pricing v4: a franchisee code needs an Enterprise outlet.
    await this.franchises.assertNetworkWritable(franchiseId, userId, now);
    const hqAccess = opts.hqAccess ?? 'console';
    const open = await this.prisma.franchiseInvite.count({
      where: {
        franchiseId,
        kind: 'outlet',
        status: 'pending',
        expiresAt: { gt: now },
      },
    });
    if (open >= MAX_OPEN_JOIN_CODES) {
      throw new ConflictException({
        code: 'FRANCHISE_JOIN_CODES_LIMIT',
        message: 'This brand has too many open join codes. Revoke one first.',
        details: { limit: MAX_OPEN_JOIN_CODES },
      });
    }
    const expiresAt = new Date(now.getTime() + JOIN_CODE_TTL_MS);
    // A collision on the unique hash (about 1 in 2^39 per open code) is
    // retried with a fresh code.
    for (let attempt = 0; ; attempt++) {
      const code = generateJoinCode();
      try {
        const invite = await this.prisma.$transaction(async (tx) => {
          const row = await tx.franchiseInvite.create({
            data: {
              franchiseId,
              kind: 'outlet',
              codeHash: hashJoinCode(code, 'outlet'),
              relation: 'franchisee',
              hqAccess,
              invitedByUserId: userId,
              expiresAt,
            },
            select: { id: true },
          });
          await recordFranchiseAudit(tx, {
            franchiseId,
            actorUserId: userId,
            action: 'franchise.invite_created',
            targetType: 'invite',
            targetId: row.id,
            details: { kind: 'outlet', hqAccess },
          });
          return row;
        });
        return {
          id: invite.id,
          code: formatJoinCode(code),
          hqAccess,
          expiresAt,
        };
      } catch (e) {
        const unique =
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002';
        if (!unique || attempt >= 2) throw e;
      }
    }
  }

  async listJoinCodes(
    franchiseId: string,
    userId: string,
    now = new Date(),
  ): Promise<JoinCodeRowDto[]> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    const rows = await this.prisma.franchiseInvite.findMany({
      where: { franchiseId, kind: 'outlet' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        status: true,
        hqAccess: true,
        expiresAt: true,
        createdAt: true,
        acceptedAt: true,
        acceptedBusinessId: true,
      },
    });
    // Only outlets still in this brand are named (one that left is the
    // other owner's business again).
    const acceptedIds = rows
      .map((r) => r.acceptedBusinessId)
      .filter((id): id is string => !!id);
    const members = acceptedIds.length
      ? await this.prisma.business.findMany({
          where: { id: { in: acceptedIds }, franchiseId },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(members.map((b) => [b.id, b.name]));
    return rows.map((r) => ({
      id: r.id,
      status:
        r.status === 'pending' && r.expiresAt <= now ? 'expired' : r.status,
      hqAccess: r.hqAccess,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      acceptedAt: r.acceptedAt,
      acceptedBusinessId:
        r.acceptedBusinessId && names.has(r.acceptedBusinessId)
          ? r.acceptedBusinessId
          : null,
      acceptedBusinessName: r.acceptedBusinessId
        ? (names.get(r.acceptedBusinessId) ?? null)
        : null,
    }));
  }

  async revokeJoinCode(
    franchiseId: string,
    inviteId: string,
    userId: string,
  ): Promise<void> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.franchiseInvite.updateMany({
        where: { id: inviteId, franchiseId, kind: 'outlet', status: 'pending' },
        data: { status: 'revoked' },
      });
      if (res.count !== 1) {
        throw new NotFoundException('No open join code with that id');
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.invite_revoked',
        targetType: 'invite',
        targetId: inviteId,
        details: { kind: 'outlet' },
      });
    });
  }

  // ==================== Outlet owner: join ====================

  /**
   * A live join code (pending, unexpired, under the look cap, its brand
   * active and finished or not), counting this look. Anything else is the
   * one `FRANCHISE_JOIN_CODE_INVALID` answer.
   */
  private async lookUpJoinCode(rawCode: string, now: Date) {
    const code = normalizeJoinCode(rawCode);
    if (!code) throw JOIN_CODE_INVALID();
    const invite = await this.prisma.franchiseInvite.findUnique({
      where: { codeHash: hashJoinCode(code, 'outlet') },
      select: {
        id: true,
        kind: true,
        status: true,
        attempts: true,
        expiresAt: true,
        hqAccess: true,
        franchiseId: true,
        franchise: {
          select: { name: true, logo: true, status: true, ownerId: true },
        },
      },
    });
    if (
      !invite ||
      invite.kind !== 'outlet' ||
      invite.status !== 'pending' ||
      invite.expiresAt <= now ||
      invite.attempts >= JOIN_CODE_MAX_ATTEMPTS ||
      invite.franchise.status !== 'active'
    ) {
      throw JOIN_CODE_INVALID();
    }
    // Every look counts; at the cap the code is burned (a leaked code can't
    // be probed forever).
    const counted = await this.prisma.franchiseInvite.updateMany({
      where: {
        id: invite.id,
        status: 'pending',
        attempts: { lt: JOIN_CODE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) throw JOIN_CODE_INVALID();
    return invite;
  }

  /** The caller's own live businesses that are in no brand. */
  private async joinableBusinesses(userId: string) {
    const rows = await this.prisma.business.findMany({
      where: {
        ownerId: userId,
        franchiseId: null,
        // RX-08: a warehouse never joins as a franchisee.
        businessKind: 'store',
        status: { notIn: ['deleted', 'suspended'] },
        closingRequestedAt: null,
      },
      select: { id: true, name: true, slug: true, type: true },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return rows;
  }

  async previewJoin(
    userId: string,
    rawCode: string,
    now = new Date(),
  ): Promise<JoinConsentDto> {
    const invite = await this.lookUpJoinCode(rawCode, now);
    const [businesses, twoFactorRequired] = await Promise.all([
      this.joinableBusinesses(userId),
      this.twoFactorEnabled(userId),
    ]);
    return {
      brand: { name: invite.franchise.name, logo: invite.franchise.logo },
      relation: 'franchisee',
      suggestedHqAccess: invite.hqAccess ?? 'console',
      expiresAt: invite.expiresAt,
      // ML-1: what joining by code gives HQ, the brand owner's own
      // business included (history from before stays off until its owner
      // turns it on in Settings › Brand).
      ...consentLists(null),
      historyChoice: invite.franchise.ownerId === userId,
      businesses,
      twoFactorRequired,
    };
  }

  async acceptJoin(
    userId: string,
    dto: AcceptJoinCodeDto,
    headers: IncomingHttpHeaders,
    now = new Date(),
  ): Promise<OutletJoinedDto> {
    const invite = await this.lookUpJoinableCode(dto.code, userId, now);
    const business = await this.prisma.business.findUnique({
      where: { id: dto.businessId },
      select: {
        id: true,
        ownerId: true,
        franchiseId: true,
        status: true,
        closingRequestedAt: true,
      },
    });
    // Someone else's business (or none) is the same answer: the caller
    // learns nothing about a business that isn't theirs.
    if (!business || business.ownerId !== userId) {
      throw new ForbiddenException({
        code: 'OUTLET_OWNER_REQUIRED',
        message: "Only this business's owner can do this.",
      });
    }
    assertOutletEligible(business);
    if (business.franchiseId) {
      throw new ConflictException({
        code: 'OUTLET_IN_FRANCHISE',
        message: 'This business already belongs to a brand. Leave it first.',
      });
    }
    await this.assertStepUp(userId, dto.twoFactorCode, headers, 'join_brand');

    const franchiseId = invite.franchiseId;
    const { row, revision } = await this.prisma.$transaction(
      async (tx) => {
        const used = await tx.franchiseInvite.updateMany({
          where: { id: invite.id, status: 'pending', expiresAt: { gt: now } },
          data: {
            status: 'accepted',
            acceptedAt: now,
            acceptedByUserId: userId,
            acceptedBusinessId: business.id,
            hqAccess: dto.hqAccess,
          },
        });
        if (used.count !== 1) throw JOIN_CODE_INVALID();
        return this.franchises.linkOutletInTx(tx, {
          franchiseId,
          businessId: business.id,
          actorUserId: userId,
          relation: 'franchisee',
          hqAccess: dto.hqAccess,
          configSource: 'hybrid',
          franchiseAction: 'franchise.outlet_joined',
          expectedOwnerId: userId,
          details: { inviteId: invite.id },
        });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    this.franchises.emitMembershipCatalogChanged([
      { businessId: business.id, revision },
    ]);
    // HQ members gain what the owner chose; their cached "no access" and
    // switcher lists are stale.
    await invalidateBusinessAccess(this.cache, this.prisma, business.id);
    this.logger.log(
      `Business ${business.id} joined franchise ${franchiseId} as franchisee (${dto.hqAccess})`,
    );
    return {
      businessId: business.id,
      franchiseId,
      relation: row.franchiseRelation ?? 'franchisee',
      hqAccess: row.hqAccess ?? dto.hqAccess,
      joinedAt: row.franchiseJoinedAt ?? now,
    };
  }

  // ==================== Outlet: Settings › Brand ====================

  /** The business, for an action only its own owner may take. */
  private async ownedOutlet(businessId: string, userId: string) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        ownerId: true,
        franchiseId: true,
        franchiseRelation: true,
        hqAccess: true,
        status: true,
        closingRequestedAt: true,
      },
    });
    if (!business) throw new NotFoundException('Business not found');
    // A franchise owner reaching a company outlet through the brand (or a
    // manager) is not the owner: HQ removes outlets from its own console.
    if (business.ownerId !== userId) {
      throw new ForbiddenException({
        code: 'OUTLET_OWNER_REQUIRED',
        message: "Only this business's owner can do this.",
      });
    }
    return business;
  }

  private static notInFranchise() {
    return new ConflictException({
      code: 'OUTLET_NOT_IN_FRANCHISE',
      message: "This business isn't part of a brand.",
    });
  }

  async getOutletBrand(
    businessId: string,
    userId: string,
    now = new Date(),
  ): Promise<OutletBrandDto> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: OUTLET_BRAND_SELECT,
    });
    if (!business) throw new NotFoundException('Business not found');
    const isOwner = business.ownerId === userId;
    const transfer =
      isOwner && business.franchiseId
        ? await this.prisma.franchiseInvite.findFirst({
            where: {
              businessId,
              franchiseId: business.franchiseId,
              kind: 'transfer',
              status: 'pending',
              expiresAt: { gt: now },
            },
            select: { id: true, email: true, expiresAt: true },
          })
        : null;
    // RX-36: the outlet's own coverage (its own rows only).
    const coverage = business.franchiseId
      ? (await outletCoverage(this.prisma, [businessId], now)).get(businessId)
      : undefined;
    return {
      franchise: business.franchise
        ? {
            id: business.franchise.id,
            name: business.franchise.name,
            logo: business.franchise.logo,
            status: business.franchise.status,
          }
        : null,
      relation: business.franchiseId ? business.franchiseRelation : null,
      hqAccess: business.franchiseId ? business.hqAccess : null,
      joinedAt: business.franchiseId ? business.franchiseJoinedAt : null,
      isOwner,
      pendingTransfer: transfer
        ? {
            id: transfer.id,
            email: maskEmail(transfer.email ?? ''),
            expiresAt: transfer.expiresAt,
          }
        : null,
      // What HQ sees here (ML-1: with its earlier history for the brand
      // owner's own business), and the owner's choice about it.
      ...outletHqView(business),
      coverage: coverage
        ? { state: coverage.state, graceUntil: coverage.graceUntil }
        : null,
    };
  }

  /** A franchisee outlet's owner changes what HQ gets there. */
  async setHqAccess(
    businessId: string,
    userId: string,
    hqAccess: HqAccessLevel,
  ): Promise<OutletBrandDto> {
    const business = await this.ownedOutlet(businessId, userId);
    const franchiseId = business.franchiseId;
    if (!franchiseId) throw OutletLifecycleService.notInFranchise();
    if (business.franchiseRelation !== 'franchisee') {
      throw new ConflictException({
        code: 'OUTLET_HQ_ACCESS_FIXED',
        message: 'A company outlet always gives HQ manager access.',
      });
    }
    if (business.hqAccess !== hqAccess) {
      await this.prisma.$transaction(async (tx) => {
        const moved = await tx.business.updateMany({
          where: {
            id: businessId,
            ownerId: userId,
            franchiseId,
            franchiseRelation: 'franchisee',
          },
          data: { hqAccess },
        });
        if (moved.count !== 1) throw OutletLifecycleService.notInFranchise();
        await recordFranchiseAudit(tx, {
          franchiseId,
          actorUserId: userId,
          action: 'franchise.outlet_hq_access_changed',
          targetType: 'outlet',
          targetId: businessId,
          businessId,
          details: { from: business.hqAccess, to: hqAccess },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'franchise.hq_access_changed',
            resource: 'business',
            resourceId: businessId,
            details: { franchiseId, from: business.hqAccess, to: hqAccess },
          },
          select: { id: true },
        });
      });
      // HQ members' outlet role moved (MANAGER ↔ none) at once.
      await invalidateBusinessAccess(this.cache, this.prisma, businessId);
    }
    return this.getOutletBrand(businessId, userId);
  }

  /**
   * ML-1: the owner's "Show history from before this store joined". Only
   * the brand owner's own outlet (`OUTLET_HISTORY_FIXED` otherwise); audited
   * on both sides; HQ members' cached reads follow on their next request.
   */
  async setHistory(
    businessId: string,
    userId: string,
    dto: SetOutletHistoryDto,
    headers: IncomingHttpHeaders,
  ): Promise<OutletBrandDto> {
    const business = await this.ownedOutlet(businessId, userId);
    assertOutletEligible(business);
    const franchiseId = business.franchiseId;
    if (!franchiseId) throw OutletLifecycleService.notInFranchise();
    // Widening what HQ reads is a consent, like a join or a transfer.
    if (dto.showHistory) {
      await this.assertStepUp(
        userId,
        dto.twoFactorCode,
        headers,
        'show_brand_history',
      );
    }
    await this.prisma.$transaction((tx) =>
      saveHistoryChoiceInTx(tx, {
        businessId,
        franchiseId,
        userId,
        show: dto.showHistory,
      }),
    );
    return this.getOutletBrand(businessId, userId);
  }

  /** The outlet's own owner takes it out of the brand, effective at once. */
  async leave(
    businessId: string,
    userId: string,
  ): Promise<{ left: boolean; franchiseId: string }> {
    const business = await this.ownedOutlet(businessId, userId);
    const franchiseId = business.franchiseId;
    if (!franchiseId) throw OutletLifecycleService.notInFranchise();
    // Never gated by plan or by the brand's status (franchise-plan §3.7):
    // an outlet can always leave.
    const revision = await this.prisma.$transaction(
      (tx) =>
        this.franchises.unlinkOutletInTx(tx, {
          franchiseId,
          businessId,
          actorUserId: userId,
          franchiseAction: 'franchise.outlet_left',
          reason: 'left',
          expectedOwnerId: userId,
        }),
      { timeout: 30_000, maxWait: 10_000 },
    );
    this.franchises.emitMembershipCatalogChanged([{ businessId, revision }]);
    // Every brand member's cached access to this outlet goes now (the row
    // no longer names the brand, so it is named here).
    await invalidateBusinessAccess(this.cache, this.prisma, businessId, {
      franchiseIds: [franchiseId],
    });
    this.logger.log(`Business ${businessId} left franchise ${franchiseId}`);
    return { left: true, franchiseId };
  }

  // ==================== Ownership transfer ====================

  async startTransfer(
    businessId: string,
    userId: string,
    email: string,
    now = new Date(),
  ): Promise<TransferStartedDto> {
    const business = await this.ownedOutlet(businessId, userId);
    const franchiseId = business.franchiseId;
    if (!franchiseId) throw OutletLifecycleService.notInFranchise();
    assertOutletEligible(business);
    const address = email.trim().toLowerCase();
    // Pricing v4 H1: handing a company outlet to someone who isn't a brand
    // owner makes it a franchisee, which only an Enterprise brand may have.
    await this.assertTransferKeepsCompany(business, address, now);
    const expiresAt = new Date(now.getTime() + JOIN_CODE_TTL_MS);
    for (let attempt = 0; ; attempt++) {
      const code = generateJoinCode();
      try {
        const invite = await this.prisma.$transaction(async (tx) => {
          // One pending transfer per outlet: a new one replaces the old.
          await tx.franchiseInvite.updateMany({
            where: { businessId, kind: 'transfer', status: 'pending' },
            data: { status: 'revoked' },
          });
          const row = await tx.franchiseInvite.create({
            data: {
              franchiseId,
              kind: 'transfer',
              codeHash: hashJoinCode(code, 'transfer'),
              email: address,
              businessId,
              invitedByUserId: userId,
              expiresAt,
            },
            select: { id: true },
          });
          // The recipient's address stays on the invite only (erased with
          // the person); the audit rows carry the invite id.
          await recordFranchiseAudit(tx, {
            franchiseId,
            actorUserId: userId,
            action: 'franchise.outlet_transfer_started',
            targetType: 'invite',
            targetId: row.id,
            businessId,
            details: { kind: 'transfer' },
          });
          await tx.auditLog.create({
            data: {
              businessId,
              userId,
              action: 'business.ownership_transfer_started',
              resource: 'business',
              resourceId: businessId,
              details: { franchiseId, inviteId: row.id },
            },
            select: { id: true },
          });
          return row;
        });
        return { id: invite.id, code: formatJoinCode(code), expiresAt };
      } catch (e) {
        const unique =
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002';
        if (!unique || attempt >= 2) throw e;
      }
    }
  }

  async cancelTransfer(businessId: string, userId: string): Promise<void> {
    const business = await this.ownedOutlet(businessId, userId);
    await this.prisma.$transaction(async (tx) => {
      const pending = await tx.franchiseInvite.findFirst({
        where: { businessId, kind: 'transfer', status: 'pending' },
        select: { id: true, franchiseId: true },
      });
      if (!pending) throw new NotFoundException('No pending transfer');
      await tx.franchiseInvite.updateMany({
        where: { id: pending.id, status: 'pending' },
        data: { status: 'revoked' },
      });
      await recordFranchiseAudit(tx, {
        franchiseId: pending.franchiseId,
        actorUserId: userId,
        action: 'franchise.outlet_transfer_cancelled',
        targetType: 'invite',
        targetId: pending.id,
        businessId: business.id,
        details: { kind: 'transfer' },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'business.ownership_transfer_cancelled',
          resource: 'business',
          resourceId: businessId,
          details: { inviteId: pending.id },
        },
        select: { id: true },
      });
    });
  }

  /**
   * A live transfer code for the caller: pending, unexpired, under the look
   * cap, issued to the caller's own address, and its outlet still a live
   * business in the brand it was started in. Anything else is the one
   * `OUTLET_TRANSFER_INVALID` answer (so the code can't be used to learn
   * whose outlet it is).
   */
  private async lookUpTransfer(userId: string, rawCode: string, now: Date) {
    const code = normalizeJoinCode(rawCode);
    if (!code) throw TRANSFER_INVALID();
    const [invite, user] = await Promise.all([
      this.prisma.franchiseInvite.findUnique({
        where: { codeHash: hashJoinCode(code, 'transfer') },
        select: {
          id: true,
          kind: true,
          status: true,
          attempts: true,
          expiresAt: true,
          email: true,
          businessId: true,
          franchiseId: true,
          invitedByUserId: true,
          franchise: { select: { name: true, logo: true, status: true } },
        },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, twoFactorEnabled: true },
      }),
    ]);
    if (
      !invite ||
      !user ||
      invite.kind !== 'transfer' ||
      invite.status !== 'pending' ||
      invite.expiresAt <= now ||
      invite.attempts >= JOIN_CODE_MAX_ATTEMPTS ||
      !invite.businessId ||
      (invite.email ?? '') !== user.email.trim().toLowerCase()
    ) {
      throw TRANSFER_INVALID();
    }
    const counted = await this.prisma.franchiseInvite.updateMany({
      where: {
        id: invite.id,
        status: 'pending',
        attempts: { lt: JOIN_CODE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) throw TRANSFER_INVALID();
    const business = await this.prisma.business.findUnique({
      where: { id: invite.businessId },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        ownerId: true,
        franchiseId: true,
        franchiseRelation: true,
        hqAccess: true,
        businessKind: true,
        status: true,
        closingRequestedAt: true,
      },
    });
    if (
      !business ||
      business.franchiseId !== invite.franchiseId ||
      !outletEligible(business) ||
      business.ownerId === userId ||
      // Only the owner who started it can hand the outlet over: a transfer
      // started by an earlier owner is dead.
      business.ownerId !== invite.invitedByUserId
    ) {
      throw TRANSFER_INVALID();
    }
    return {
      invite: { ...invite, businessId: invite.businessId },
      business,
      twoFactorRequired: !!user.twoFactorEnabled,
    };
  }

  /**
   * Pricing v4 H1: a company outlet transferred to an address that isn't an
   * active owner of the brand becomes a franchisee: refuse unless the brand
   * is covered for a franchise network (Enterprise). A franchisee outlet
   * changing hands stays a franchisee (the network doesn't grow).
   */
  private async assertTransferKeepsCompany(
    business: { franchiseId: string | null; franchiseRelation: string | null },
    email: string,
    now: Date,
  ): Promise<void> {
    const franchiseId = business.franchiseId;
    if (!franchiseId || business.franchiseRelation === 'franchisee') return;
    const owner = await this.prisma.franchiseUser.findFirst({
      where: {
        franchiseId,
        status: 'active',
        role: USER_ROLES.FRANCHISE_OWNER,
        user: { email },
      },
      select: { userId: true },
    });
    if (owner) return;
    await this.franchises.assertNetworkWritable(franchiseId, '', now);
  }

  /**
   * Pricing v4 L1: a join code, looked up for accepting. A join brings in a
   * franchisee, so the brand must still be on Enterprise now (`network`
   * gate), not only when the code was made.
   */
  private async lookUpJoinableCode(rawCode: string, userId: string, now: Date) {
    const invite = await this.lookUpJoinCode(rawCode, now);
    await this.franchises.assertNetworkWritable(
      invite.franchiseId,
      userId,
      now,
    );
    return invite;
  }

  /**
   * Pricing v4 H1: re-checked at accept (coverage may have lapsed since the
   * start): a company outlet becoming a franchisee needs an Enterprise brand.
   */
  private async assertTransferRelation(
    franchiseId: string,
    userId: string,
    business: { franchiseRelation: string | null },
    relation: 'company' | 'franchisee',
    now: Date,
  ): Promise<void> {
    if (
      relation !== 'franchisee' ||
      business.franchiseRelation === 'franchisee'
    ) {
      return;
    }
    await this.franchises.assertNetworkWritable(franchiseId, userId, now);
  }

  /** `company` when the new owner owns the brand, else `franchisee`. */
  private async relationFor(
    franchiseId: string,
    userId: string,
  ): Promise<'company' | 'franchisee'> {
    const member = await this.prisma.franchiseUser.findFirst({
      where: {
        franchiseId,
        userId,
        status: 'active',
        role: USER_ROLES.FRANCHISE_OWNER,
      },
      select: { id: true },
    });
    return member ? 'company' : 'franchisee';
  }

  async previewTransfer(
    userId: string,
    rawCode: string,
    now = new Date(),
  ): Promise<TransferConsentDto> {
    const { invite, business, twoFactorRequired } = await this.lookUpTransfer(
      userId,
      rawCode,
      now,
    );
    const relationAfter = await this.relationFor(invite.franchiseId, userId);
    // RX-08: a warehouse goes only to an owner of its brand.
    if (isWarehouse(business.businessKind) && relationAfter !== 'company') {
      throw warehouseStaysInBrand();
    }
    return {
      business: { name: business.name, type: business.type },
      brand: { name: invite.franchise.name, logo: invite.franchise.logo },
      relationAfter,
      expiresAt: invite.expiresAt,
      // A company outlet gives HQ manager access; HQ never reads it from
      // before the purchase (ML-1 `owner_since`).
      ...consentLists(relationAfter === 'company' ? 'manager' : null),
      twoFactorRequired,
    };
  }

  async acceptTransfer(
    userId: string,
    dto: AcceptTransferDto,
    headers: IncomingHttpHeaders,
    now = new Date(),
  ): Promise<TransferAcceptedDto> {
    const { invite, business } = await this.lookUpTransfer(
      userId,
      dto.code,
      now,
    );
    await this.assertStepUp(
      userId,
      dto.twoFactorCode,
      headers,
      'accept_outlet_transfer',
    );
    const franchiseId = invite.franchiseId;
    const relation = await this.relationFor(franchiseId, userId);
    await this.assertTransferRelation(
      franchiseId,
      userId,
      business,
      relation,
      now,
    );
    // RX-08: franchisee <-> company is a sale; a warehouse stays the brand's.
    if (isWarehouse(business.businessKind) && relation !== 'company') {
      throw warehouseStaysInBrand();
    }
    // A company outlet always gives HQ manager access; a franchisee picks.
    const hqAccess: HqAccessLevel =
      relation === 'company' ? 'manager' : (dto.hqAccess ?? 'console');
    const keepPreviousOwner = dto.keepPreviousOwner === true;

    await transferBusinessOwnership(
      {
        prisma: this.prisma,
        gateway: this.gateway,
        cache: this.cache,
        events: this.events,
        subscriptions: this.subscriptions,
        logger: this.logger,
      },
      {
        businessId: business.id,
        newOwnerId: userId,
        previousOwner: keepPreviousOwner ? 'manager' : 'remove',
        franchiseIds: [franchiseId],
        tenantAudit: {
          userId,
          action: 'business.ownership_transferred',
          details: { franchiseId, inviteId: invite.id, via: 'franchise' },
        },
        inTx: async (tx, { previousOwnerId }) => {
          const used = await tx.franchiseInvite.updateMany({
            where: { id: invite.id, status: 'pending', expiresAt: { gt: now } },
            data: {
              status: 'accepted',
              acceptedAt: now,
              acceptedByUserId: userId,
              acceptedBusinessId: business.id,
              relation,
              hqAccess,
            },
          });
          if (used.count !== 1) throw TRANSFER_INVALID();
          // Still in the brand the transfer was started in, at commit.
          const moved = await tx.business.updateMany({
            where: { id: business.id, franchiseId },
            data: { franchiseRelation: relation, hqAccess },
          });
          if (moved.count !== 1) throw TRANSFER_INVALID();
          await recordFranchiseAudit(tx, {
            franchiseId,
            actorUserId: userId,
            action: 'franchise.outlet_transferred',
            targetType: 'outlet',
            targetId: business.id,
            businessId: business.id,
            details: {
              inviteId: invite.id,
              previousOwnerId,
              relationFrom: business.franchiseRelation,
              relationTo: relation,
              hqAccessFrom: business.hqAccess,
              hqAccessTo: hqAccess,
              previousOwnerKept: keepPreviousOwner,
            },
          });
        },
      },
    );
    this.logger.log(
      `Business ${business.id} (franchise ${franchiseId}) transferred to ${userId} as ${relation}`,
    );
    // §3.6 (as the admin transfer): the new owner is asked to choose a plan
    // before a plan the previous owner pays for ends. After commit; a mail
    // failure never undoes the transfer.
    await this.notices
      ?.notifyNewOwner(business.id, userId)
      .catch((err: unknown) =>
        this.logger.warn(
          `Outlet transfer of ${business.id}: new-owner notice failed: ${err instanceof Error ? err.name : 'error'}`,
        ),
      );
    return {
      businessId: business.id,
      slug: business.slug,
      type: business.type,
      relation,
      hqAccess,
    };
  }

  // ==================== Helpers ====================

  private async twoFactorEnabled(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorEnabled: true },
    });
    return !!user?.twoFactorEnabled;
  }

  /**
   * Step-up (franchise-plan §4: "acceptance needs step-up"): a caller with
   * two-step verification on must enter a current code (TOTP or backup)
   * with the accept. Checked by Better Auth's two-factor plugin against the
   * signed-in session, so its lockout and backup-code use apply.
   */
  private async assertStepUp(
    userId: string,
    code: string | undefined,
    headers: IncomingHttpHeaders,
    action: string,
  ): Promise<void> {
    if (!(await this.twoFactorEnabled(userId))) return;
    if (!code) {
      throw new ForbiddenException({
        code: 'STEP_UP_REQUIRED',
        message: 'Enter a code from your authenticator app to continue.',
        details: { action },
      });
    }
    const clean = code.replace(/[\s-]/g, '');
    const api = this.betterAuth?.api as unknown as TwoFactorApi | undefined;
    try {
      if (!api) throw new Error('two-factor API unavailable');
      const opts = { body: { code: clean }, headers: fromNodeHeaders(headers) };
      if (/^\d{6}$/.test(clean)) await api.verifyTOTP(opts);
      else await api.verifyBackupCode(opts);
    } catch {
      throw new BadRequestException({
        code: 'STEP_UP_INVALID',
        message: "That code didn't work. Enter the current code from your app.",
      });
    }
  }
}
