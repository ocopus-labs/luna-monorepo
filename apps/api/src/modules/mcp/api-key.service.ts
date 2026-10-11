import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  UnauthorizedException,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { createHash, timingSafeEqual } from 'crypto';
import {
  API_KEY_LIMIT,
  apiKeyAccessLevel,
  buildApiKeyCatalogue,
  type ApiKeyCatalogue,
  type ApiKeyInactiveReason,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { SubscriptionService } from 'src/modules/subscription/subscription.service';
import { MailService } from 'src/modules/mail';
import { CreateApiKeyDto, UpdateApiKeyExpiryDto } from './dto';
import {
  USER_ROLES,
  getEffectivePermissions,
  isOwnerRole,
} from 'src/lib/auth/roles.constants';
import {
  accessCacheKeys,
  isBusinessBlocked,
  loadBusinessAccessState,
  loadCachedMembership,
} from 'src/lib/common/utils/access-cache.util';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import {
  DESTRUCTIVE_SCOPE,
  VALID_SCOPES,
  filterScopesByFeatures,
  graceReadOnlyScopes,
} from './scopes';
import { McpSessionStore } from './mcp-session-store';
import {
  assertExpiry,
  inactiveReasonOf,
  isExpired,
  looksLikeApiKey,
  mintRawKey,
  rotatedExpiry,
  stillListed,
  truncateIp,
} from './api-key.rules';

/** The ENTERPRISE plan feature that sells machine access (`PlanFeatures.api`). */
export const API_PLAN_FEATURE = 'api';

/** How long a business's plan answer is reused by key validation. */
const PLAN_CACHE_TTL_MS = 60_000;

/** Lifecycle rows shown in "Recent key activity" (BE-KEY-12). */
const ACTIVITY_LIMIT = 20;

/** `AuditLog.resource` for key lifecycle rows. */
export const API_KEY_AUDIT_RESOURCE = 'api_key';

export const API_KEY_AUDIT_ACTIONS = {
  created: 'api_key.created',
  rotated: 'api_key.rotated',
  revoked: 'api_key.revoked',
  expirySet: 'api_key.expiry_set',
} as const;

/**
 * Roles that may mint, rotate and revoke API keys, and whose keys keep working
 * (AI-01). STAFF and ACCOUNTANT are excluded: a key is unattended
 * automation, and those roles were never meant to delegate their access to it.
 */
export const API_KEY_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/**
 * The caller managing keys, as BusinessAccessGuard resolved them
 * (`@CurrentBusinessUser()`), plus their user id and where the request came
 * from (for the audit row).
 */
export interface ApiKeyActor {
  userId: string;
  role: string;
  permissions?: readonly string[];
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Why `validate` refused a key. The MCP endpoint answers every one of these
 * with the same generic 401 (BE-KEY-07); the reason is for logs and tests.
 */
export class ApiKeyRejectedException extends UnauthorizedException {
  constructor(readonly reason: 'malformed' | 'unknown' | ApiKeyInactiveReason) {
    super({ code: 'UNAUTHENTICATED', message: 'Invalid API key' });
  }
}

export interface ValidatedApiKey {
  id: string;
  name: string;
  userId: string;
  restaurantId: string;
  /** The key's scopes, narrowed to what the business and minter allow *now*. */
  scopes: string[];
  /** The key's permissions ∩ the minter's current effective permissions. */
  permissions: string[];
  /** The minter's current business role here. */
  role: string;
  /** Scopes limited to read tools: the business is in its feature grace period. */
  readOnlyScopes: string[];
  rateLimit: number;
  userName: string;
}

const KEY_SELECT = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  permissions: true,
  rateLimit: true,
  lastUsedAt: true,
  lastUsedIp: true,
  expiresAt: true,
  isActive: true,
  inactiveReason: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
  userId: true,
} as const;

/** The scopes a role may put on a key: `destructive` is owners-only. */
function grantableScopes(role: string): string[] {
  return VALID_SCOPES.filter(
    (s) => s !== DESTRUCTIVE_SCOPE || isOwnerRole(role),
  );
}

/** Usable now: not revoked and not expired (BE-KEY-04). */
function usableWhere(restaurantId: string, now: Date) {
  return {
    restaurantId,
    isActive: true,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

/** A key that can change something: any write permission, or `destructive`. */
function hasWriteAccess(key: {
  scopes: readonly string[];
  permissions: readonly string[];
}): boolean {
  return (
    key.scopes.includes(DESTRUCTIVE_SCOPE) ||
    apiKeyAccessLevel(key.permissions) === 'write'
  );
}

/**
 * The prefix as it may be written down. Keys minted before BE-KEY-06 stored
 * the first 6 hex of their secret as the prefix; audit rows keep only the
 * `pos_k_` marker for those, so no live secret bits land in the log.
 */
export function safeDisplayPrefix(prefix: string): string {
  return /^pos_k_[a-z2-9]{8}$/.test(prefix) ? prefix : 'pos_k_';
}

function notFound(): NotFoundException {
  return new NotFoundException({
    code: 'API_KEY_NOT_FOUND',
    message: 'API key not found or already revoked.',
  });
}

export interface ApiKeyListRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  permissions: string[];
  access: 'read' | 'write';
  destructive: boolean;
  lastUsedAt: Date | null;
  lastUsedIp: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  /** True while the key works. */
  isActive: boolean;
  inactiveReason: ApiKeyInactiveReason | null;
  revokedAt: Date | null;
  revokedBy: { id: string; name: string | null } | null;
  userId: string;
  user: { id: string; name: string | null; email: string } | null;
}

export interface ApiKeyActivityRow {
  id: string;
  action: string;
  keyId: string | null;
  keyName: string | null;
  keyPrefix: string | null;
  actor: { id: string; name: string | null } | null;
  createdAt: Date;
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionService: SubscriptionService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly sessions: McpSessionStore,
    @Optional() private readonly mail?: MailService,
  ) {}

  /**
   * Refuses roles that may not manage keys with the same `ROLE_REQUIRED` the
   * route guard sends, so a client handles one code (BE-KEY-11 retired the
   * unreachable `API_KEY_ROLE_REQUIRED`).
   */
  private assertKeyRole(role: string): void {
    if (!API_KEY_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only owners and managers can manage API keys.',
        details: { requiredRoles: [...API_KEY_ROLES] },
      });
    }
  }

  /**
   * Whether the business's own plan grants the registry `api` feature
   * (ENTERPRISE tier, D7), the same tier check FeatureAccessGuard runs
   * (AI-04). Cached briefly because validation runs on every MCP request;
   * `invalidateBusinessBilling` drops the entry on every plan change.
   */
  private async hasApiPlan(restaurantId: string): Promise<boolean> {
    const key = accessCacheKeys.planFeature(API_PLAN_FEATURE, restaurantId);
    const cached = await this.cacheManager.get<boolean>(key);
    if (typeof cached === 'boolean') return cached;
    const allowed = await this.subscriptionService.checkBusinessFeatureAccess(
      restaurantId,
      API_PLAN_FEATURE,
    );
    await this.cacheManager.set(key, allowed, PLAN_CACHE_TTL_MS);
    return allowed;
  }

  private async assertApiPlan(restaurantId: string): Promise<void> {
    if (!(await this.hasApiPlan(restaurantId))) {
      throw new ForbiddenException({
        code: 'PLAN_FEATURE_REQUIRED',
        feature: API_PLAN_FEATURE,
        message:
          'API access is not included in this business’s plan. Upgrade to Enterprise to use API keys.',
      });
    }
  }

  /**
   * Everything that decides whether `actor` may hold a key with these grants.
   * Run by `generate`, and by `rotate` *before* it revokes the old key, so a
   * rotation that would now be refused leaves the old key working.
   */
  private async assertCanMint(
    actor: ApiKeyActor,
    restaurantId: string,
    scopes: readonly string[],
    permissions: readonly string[],
  ): Promise<void> {
    this.assertKeyRole(actor.role);
    await this.assertApiPlan(restaurantId);

    // Ceiling = the caller's *effective* permissions (role defaults minus
    // anything an owner revoked from them), not the role defaults (AI-03).
    // `destructive` unlocks deletes/refunds with nobody watching (AI-01).
    const held = new Set(
      getEffectivePermissions(actor.role, actor.permissions),
    );
    const allowedScopes = new Set(grantableScopes(actor.role));
    const refusedPermissions = permissions.filter((p) => !held.has(p));
    const refusedScopes = scopes.filter((s) => !allowedScopes.has(s));
    if (refusedPermissions.length > 0 || refusedScopes.length > 0) {
      throw new BadRequestException({
        code: 'API_KEY_SCOPE_NOT_GRANTABLE',
        message: `You can't grant: ${[...refusedScopes, ...refusedPermissions].join(', ')}`,
        details: {
          refused: [...refusedScopes, ...refusedPermissions],
          scopes: refusedScopes,
          permissions: refusedPermissions,
        },
      });
    }
  }

  private auditRow(
    actor: ApiKeyActor,
    restaurantId: string,
    action: string,
    key: {
      id: string;
      name: string;
      keyPrefix: string;
      scopes: readonly string[];
      permissions: readonly string[];
      expiresAt: Date | null;
    },
    extra: Record<string, unknown> = {},
  ) {
    return {
      restaurantId,
      userId: actor.userId,
      action,
      resource: API_KEY_AUDIT_RESOURCE,
      resourceId: key.id,
      ipAddress: actor.ip ?? null,
      userAgent: actor.userAgent?.slice(0, 500) ?? null,
      details: {
        keyId: key.id,
        name: key.name,
        keyPrefix: safeDisplayPrefix(key.keyPrefix),
        scopes: [...key.scopes],
        permissions: [...key.permissions],
        expiresAt: key.expiresAt ? key.expiresAt.toISOString() : null,
        ...extra,
      },
    };
  }

  async generate(
    actor: ApiKeyActor,
    restaurantId: string,
    dto: CreateApiKeyDto,
  ): Promise<{ key: string; apiKey: Record<string, unknown> }> {
    await this.assertCanMint(actor, restaurantId, dto.scopes, dto.permissions);
    const expiresAt = assertExpiry(new Date(dto.expiresAt));
    const { rawKey, displayPrefix } = mintRawKey();
    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    const apiKey = await this.prisma.$transaction(async (tx) => {
      // One mint at a time per business, so two parallel creates can't both
      // see 4 of 5 and land a sixth key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`api_keys:${restaurantId}`}))`;
      const usable = await tx.apiKey.count({
        where: usableWhere(restaurantId, new Date()),
      });
      if (usable >= API_KEY_LIMIT) {
        throw new ConflictException({
          code: 'API_KEY_LIMIT_REACHED',
          message: `This business already has ${API_KEY_LIMIT} active keys. Revoke one first.`,
          details: { limit: API_KEY_LIMIT },
        });
      }
      const created = await tx.apiKey.create({
        data: {
          name: dto.name,
          keyPrefix: displayPrefix,
          keyHash,
          userId: actor.userId,
          restaurantId,
          scopes: dto.scopes,
          permissions: dto.permissions,
          expiresAt,
        },
        select: KEY_SELECT,
      });
      await tx.auditLog.create({
        data: this.auditRow(
          actor,
          restaurantId,
          API_KEY_AUDIT_ACTIONS.created,
          created,
        ),
      });
      return created;
    });

    this.notifyOwners(actor, restaurantId, apiKey, 'created');
    return { key: rawKey, apiKey };
  }

  /**
   * Resolve a presented key. Every refusal is an `ApiKeyRejectedException`
   * carrying the reason; the MCP controller turns all of them into one
   * generic 401 and counts it against the caller's address (BE-KEY-07).
   */
  async validate(rawKey: string, ip?: string | null): Promise<ValidatedApiKey> {
    if (!looksLikeApiKey(rawKey)) {
      throw new ApiKeyRejectedException('malformed');
    }

    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    const apiKey = await this.prisma.apiKey.findUnique({
      where: { keyHash },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    });

    // The lookup is by an index on the hash, so it reveals nothing about how
    // close a guess was; the constant-time compare is belt and braces.
    if (
      !apiKey ||
      !timingSafeEqual(
        Buffer.from(apiKey.keyHash, 'hex'),
        Buffer.from(keyHash, 'hex'),
      )
    ) {
      throw new ApiKeyRejectedException('unknown');
    }

    return this.finalizeValidation(apiKey, ip);
  }

  /** Liveness checks, the minter's current standing, and the usage stamp. */
  private async finalizeValidation(
    apiKey: {
      id: string;
      name: string;
      userId: string;
      restaurantId: string;
      scopes: string[];
      permissions: string[];
      rateLimit: number;
      isActive: boolean;
      inactiveReason?: string | null;
      expiresAt: Date | null;
      user: { name: string | null; email: string };
    },
    ip?: string | null,
  ): Promise<ValidatedApiKey> {
    if (!apiKey.isActive) {
      throw new ApiKeyRejectedException(
        apiKey.inactiveReason === 'rotated' ? 'rotated' : 'revoked',
      );
    }

    if (isExpired(apiKey.expiresAt)) {
      throw new ApiKeyRejectedException('expired');
    }

    // A key acts for the member who minted it, so it can never outlive or
    // outrank them (AI-02). Both reads go through the same caches the HTTP
    // guard uses, so removing, suspending or demoting the member — and
    // suspending or deleting the business — takes effect on the next request.
    const [membership, business] = await Promise.all([
      loadCachedMembership(
        this.cacheManager,
        this.prisma,
        apiKey.userId,
        apiKey.restaurantId,
      ),
      loadBusinessAccessState(
        this.cacheManager,
        this.prisma,
        apiKey.restaurantId,
      ),
    ]);

    if (!membership || !API_KEY_ROLES.includes(membership.role)) {
      throw new ApiKeyRejectedException('minter_removed');
    }
    if (isBusinessBlocked(business.status)) {
      throw new ApiKeyRejectedException('business_status');
    }
    if (!(await this.hasApiPlan(apiKey.restaurantId))) {
      throw new ApiKeyRejectedException('plan');
    }

    const current = new Set(
      getEffectivePermissions(membership.role, membership.permissions),
    );
    const permissions = apiKey.permissions.filter((p) => current.has(p));

    const allowedScopes = new Set(grantableScopes(membership.role));
    const scopes = filterScopesByFeatures(
      apiKey.scopes.filter((s) => allowedScopes.has(s)),
      business.enabledFeatures,
    );

    // Usage stamp (non-blocking). The address is kept as its network only.
    this.prisma.apiKey
      .update({
        where: { id: apiKey.id },
        data: { lastUsedAt: new Date(), lastUsedIp: truncateIp(ip) },
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Failed to update lastUsedAt: ${err instanceof Error ? err.message : 'unknown error'}`,
        ),
      );

    return {
      id: apiKey.id,
      name: apiKey.name,
      userId: apiKey.userId,
      restaurantId: apiKey.restaurantId,
      scopes,
      permissions,
      role: membership.role,
      readOnlyScopes: graceReadOnlyScopes(
        scopes,
        business.featureGraceExpiresAt,
      ),
      rateLimit: apiKey.rateLimit,
      userName: apiKey.user.name || apiKey.user.email,
    };
  }

  /**
   * What this caller may put on a key, so the UI offers exactly that. Mirrors
   * the ceiling enforced in `generate` — if these two ever disagree,
   * `generate` wins and the user sees a coded refusal.
   */
  getGrantablePermissions(actor: ApiKeyActor): {
    role: string;
    permissions: string[];
    scopes: string[];
  } {
    this.assertKeyRole(actor.role);
    return {
      role: actor.role,
      permissions: getEffectivePermissions(actor.role, actor.permissions),
      scopes: grantableScopes(actor.role),
    };
  }

  /**
   * Scope and permission labels in this business's vocabulary, with
   * read/write flags and the server limits (BE-KEY-10). Static per business
   * type; the caller's ceiling is `grantable`.
   */
  async catalogue(
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<ApiKeyCatalogue> {
    this.assertKeyRole(actor.role);
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { type: true },
    });
    return buildApiKeyCatalogue(business?.type ?? 'restaurant');
  }

  /**
   * Owners see every key in the business (with who minted it) so they can
   * revoke a departed member's automation; everyone else sees their own.
   *
   * Each row says whether it works now and, if not, why (BE-KEY-02).
   * Revoked, rotated and expired keys drop off after 90 days (D15).
   * `activeCount` is the business-wide number of usable keys the cap counts.
   */
  async list(
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<{ keys: ApiKeyListRow[]; limit: number; activeCount: number }> {
    this.assertKeyRole(actor.role);
    const now = new Date();
    const ownerView = isOwnerRole(actor.role);
    const [rows, activeCount, business, hasPlan] = await Promise.all([
      this.prisma.apiKey.findMany({
        where: ownerView
          ? { restaurantId }
          : { restaurantId, userId: actor.userId },
        select: {
          ...KEY_SELECT,
          user: { select: { id: true, name: true, email: true } },
          revokedBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.apiKey.count({ where: usableWhere(restaurantId, now) }),
      loadBusinessAccessState(this.cacheManager, this.prisma, restaurantId),
      this.hasApiPlan(restaurantId),
    ]);

    const minters = [
      ...new Set(rows.filter((r) => r.isActive).map((r) => r.userId)),
    ];
    const standing = new Map<string, boolean>();
    await Promise.all(
      minters.map(async (userId) => {
        const m = await loadCachedMembership(
          this.cacheManager,
          this.prisma,
          userId,
          restaurantId,
        );
        standing.set(userId, !!m && API_KEY_ROLES.includes(m.role));
      }),
    );
    const businessBlocked = isBusinessBlocked(business.status);

    const keys: ApiKeyListRow[] = [];
    for (const row of rows) {
      const reason = inactiveReasonOf(
        row,
        {
          minterOk: standing.get(row.userId) ?? false,
          hasPlan,
          businessBlocked,
        },
        now,
      );
      if (!stillListed(row, reason, now)) continue;
      keys.push({
        id: row.id,
        name: row.name,
        keyPrefix: row.keyPrefix,
        scopes: row.scopes,
        permissions: row.permissions,
        access: hasWriteAccess(row) ? 'write' : 'read',
        destructive: row.scopes.includes(DESTRUCTIVE_SCOPE),
        lastUsedAt: row.lastUsedAt,
        lastUsedIp: row.lastUsedIp,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
        isActive: reason === null,
        inactiveReason: reason,
        revokedAt: row.revokedAt,
        revokedBy: row.revokedBy,
        userId: row.userId,
        user: row.user,
      });
    }
    return { keys, limit: API_KEY_LIMIT, activeCount };
  }

  /**
   * Owners may revoke any key in the business; managers only their own. The
   * lookup is scoped to `restaurantId`, so a key id from another business is a
   * 404 whoever asks. Revoking a key that is already revoked is a no-op.
   */
  async revoke(
    keyId: string,
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<void> {
    this.assertKeyRole(actor.role);
    const where = isOwnerRole(actor.role)
      ? { id: keyId, restaurantId }
      : { id: keyId, restaurantId, userId: actor.userId };
    const apiKey = await this.prisma.apiKey.findFirst({
      where,
      select: KEY_SELECT,
    });
    if (!apiKey) throw notFound();

    const revoked = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.apiKey.updateMany({
        where: { ...where, isActive: true },
        data: {
          isActive: false,
          revokedAt: now,
          revokedById: actor.userId,
          inactiveReason: 'revoked',
        },
      });
      if (count === 0) return false;
      await tx.auditLog.create({
        data: this.auditRow(
          actor,
          restaurantId,
          API_KEY_AUDIT_ACTIONS.revoked,
          apiKey,
        ),
      });
      return true;
    });
    if (revoked) {
      // Close its live MCP sessions now, including an open SSE stream that
      // would otherwise outlive the key until it next POSTs (L4).
      await this.sessions.closeForKey(keyId);
    }
  }

  /**
   * Rotation re-mints under the caller, so it is limited to their own usable
   * keys. Revoking the old key and creating the new one is one transaction
   * (BE-KEY-05): a failure leaves the old key working, and two rotations of
   * the same key can't both succeed. The new key keeps the old one's lifetime,
   * counted from now (never a past expiry).
   */
  async rotate(
    keyId: string,
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<{ key: string; apiKey: Record<string, unknown> }> {
    this.assertKeyRole(actor.role);
    const now = new Date();
    const existing = await this.prisma.apiKey.findFirst({
      where: {
        id: keyId,
        userId: actor.userId,
        ...usableWhere(restaurantId, now),
      },
      select: KEY_SELECT,
    });
    if (!existing) throw notFound();

    // Re-checked against the caller's current ceiling, so a rotation cannot
    // carry forward a revoked grant, and a refused one leaves the key as is.
    await this.assertCanMint(
      actor,
      restaurantId,
      existing.scopes,
      existing.permissions,
    );

    const { rawKey, displayPrefix } = mintRawKey();
    const keyHash = createHash('sha256').update(rawKey).digest('hex');
    const expiresAt = rotatedExpiry(existing, now);

    const apiKey = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.apiKey.updateMany({
        where: {
          id: keyId,
          restaurantId,
          userId: actor.userId,
          isActive: true,
        },
        data: {
          isActive: false,
          revokedAt: now,
          revokedById: actor.userId,
          inactiveReason: 'rotated',
        },
      });
      if (count === 0) throw notFound();
      const created = await tx.apiKey.create({
        data: {
          name: existing.name,
          keyPrefix: displayPrefix,
          keyHash,
          userId: actor.userId,
          restaurantId,
          scopes: existing.scopes,
          permissions: existing.permissions,
          rateLimit: existing.rateLimit,
          expiresAt,
        },
        select: KEY_SELECT,
      });
      await tx.auditLog.create({
        data: this.auditRow(
          actor,
          restaurantId,
          API_KEY_AUDIT_ACTIONS.rotated,
          created,
          {
            rotatedFromId: existing.id,
            rotatedFromPrefix: safeDisplayPrefix(existing.keyPrefix),
          },
        ),
      });
      return created;
    });

    await this.sessions.closeForKey(keyId);
    this.notifyOwners(actor, restaurantId, apiKey, 'rotated');
    return { key: rawKey, apiKey };
  }

  /**
   * Give a working key an expiry, or bring it forward (BE-KEY-14). For keys
   * minted before expiry was required: they keep working, and owners are
   * asked to set one. Owners for any key, managers for their own. Never
   * later than the current expiry.
   */
  async setExpiry(
    keyId: string,
    actor: ApiKeyActor,
    restaurantId: string,
    dto: UpdateApiKeyExpiryDto,
  ): Promise<ApiKeyListRow['expiresAt']> {
    this.assertKeyRole(actor.role);
    const now = new Date();
    const expiresAt = assertExpiry(new Date(dto.expiresAt), now);
    const where = {
      id: keyId,
      ...(isOwnerRole(actor.role) ? {} : { userId: actor.userId }),
      ...usableWhere(restaurantId, now),
    };
    const existing = await this.prisma.apiKey.findFirst({
      where,
      select: KEY_SELECT,
    });
    if (!existing) throw notFound();
    // Only ever shortens a key's life: extending it is what rotation is for,
    // where the grants are re-checked against the caller's ceiling.
    if (existing.expiresAt && expiresAt > existing.expiresAt) {
      throw new BadRequestException({
        code: 'API_KEY_EXPIRY_INVALID',
        message:
          'A key’s expiry can only be brought forward. Rotate it for a new lifetime.',
        details: { reason: 'later_than_current', maxDays: 365 },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.apiKey.updateMany({
        where,
        data: { expiresAt },
      });
      if (count === 0) throw notFound();
      await tx.auditLog.create({
        data: this.auditRow(
          actor,
          restaurantId,
          API_KEY_AUDIT_ACTIONS.expirySet,
          { ...existing, expiresAt },
          {
            previousExpiresAt: existing.expiresAt
              ? existing.expiresAt.toISOString()
              : null,
          },
        ),
      });
    });
    return expiresAt;
  }

  /**
   * The last 20 key lifecycle rows (BE-KEY-12): owners see the business's,
   * managers the rows for their own keys.
   */
  async activity(
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<{ items: ApiKeyActivityRow[] }> {
    this.assertKeyRole(actor.role);
    let resourceIds: string[] | undefined;
    if (!isOwnerRole(actor.role)) {
      const own = await this.prisma.apiKey.findMany({
        where: { restaurantId, userId: actor.userId },
        select: { id: true },
      });
      resourceIds = own.map((k) => k.id);
      if (resourceIds.length === 0) return { items: [] };
    }
    const rows = await this.prisma.auditLog.findMany({
      where: {
        restaurantId,
        resource: API_KEY_AUDIT_RESOURCE,
        ...(resourceIds ? { resourceId: { in: resourceIds } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: ACTIVITY_LIMIT,
      select: {
        id: true,
        action: true,
        resourceId: true,
        details: true,
        createdAt: true,
        user: { select: { id: true, name: true } },
      },
    });
    return {
      items: rows.map((r) => {
        const d =
          r.details &&
          typeof r.details === 'object' &&
          !Array.isArray(r.details)
            ? (r.details as Record<string, unknown>)
            : {};
        return {
          id: r.id,
          action: r.action,
          keyId: r.resourceId,
          keyName: typeof d.name === 'string' ? d.name : null,
          keyPrefix: typeof d.keyPrefix === 'string' ? d.keyPrefix : null,
          actor: r.user,
          createdAt: r.createdAt,
        };
      }),
    };
  }

  /**
   * Tell the business's owners when a key that can change things is created
   * or rotated (BE-KEY-13). After the commit, best-effort: a mail failure
   * never undoes or fails the key. `MAIL_DELIVERY=off` suppresses delivery in
   * `MailService`. The email names the key and its display prefix only.
   */
  private notifyOwners(
    actor: ApiKeyActor,
    restaurantId: string,
    key: {
      name: string;
      keyPrefix: string;
      scopes: readonly string[];
      permissions: readonly string[];
    },
    event: 'created' | 'rotated',
  ): void {
    if (!this.mail || !hasWriteAccess(key)) return;
    const mail = this.mail;
    void (async () => {
      const [business, minter, owners] = await Promise.all([
        this.prisma.restaurant.findUnique({
          where: { id: restaurantId },
          select: { name: true, slug: true, type: true },
        }),
        this.prisma.user.findUnique({
          where: { id: actor.userId },
          select: { name: true },
        }),
        this.prisma.businessUser.findMany({
          where: {
            restaurantId,
            role: USER_ROLES.RESTAURANT_OWNER,
            status: 'active',
          },
          select: { user: { select: { email: true } } },
        }),
      ]);
      if (!business) return;
      const who = minter?.name || 'A team member';
      const destructive = key.scopes.includes(DESTRUCTIVE_SCOPE);
      const access = destructive
        ? 'write access, including destructive actions (delete, refund, cancel)'
        : 'write access';
      const verb = event === 'created' ? 'created' : 'rotated';
      const url = `${primaryFrontendUrl()}/${business.type}/${business.slug}/settings/api-keys`;
      for (const owner of owners) {
        const email = owner.user?.email;
        if (!email) continue;
        await mail
          .sendSecurityNotice(email, {
            subject: `API key ${verb} for ${business.name}`,
            preheader: `${who} ${verb} the API key "${key.name}".`,
            heading: `An API key with ${destructive ? 'destructive' : 'write'} access was ${verb}`,
            paragraphs: [
              `${who} ${verb} the API key "${key.name}" (${key.keyPrefix}…) for ${business.name}. It has ${access}.`,
              'If you didn’t expect this, revoke the key now. Anything using it stops working straight away.',
            ],
            actions: [{ label: 'Review API keys', url }],
          })
          .catch((err: unknown) =>
            this.logger.warn(
              `API key notice not sent: ${err instanceof Error ? err.message : 'unknown error'}`,
            ),
          );
      }
    })().catch((err: unknown) =>
      this.logger.warn(
        `API key notice failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      ),
    );
  }
}
