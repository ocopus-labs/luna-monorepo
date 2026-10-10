import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Inject,
  Logger,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { SubscriptionService } from 'src/modules/subscription/subscription.service';
import { randomBytes, createHash } from 'crypto';
import { CreateApiKeyDto } from './dto';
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
import {
  DESTRUCTIVE_SCOPE,
  VALID_SCOPES,
  filterScopesByFeatures,
  graceReadOnlyScopes,
} from './scopes';
import { McpSessionStore } from './mcp-session-store';

const KEY_PREFIX = 'pos_k_';
const MAX_KEYS_DEFAULT = 5;

/** The ENTERPRISE plan feature that sells machine access (`PlanFeatures.api`). */
export const API_PLAN_FEATURE = 'api';

/** How long a business's plan answer is reused by key validation. */
const PLAN_CACHE_TTL_MS = 60_000;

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
 * (`@CurrentBusinessUser()`), plus their user id.
 */
export interface ApiKeyActor {
  userId: string;
  role: string;
  permissions?: readonly string[];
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
  expiresAt: true,
  isActive: true,
  createdAt: true,
} as const;

/** The scopes a role may put on a key: `destructive` is owners-only. */
function grantableScopes(role: string): string[] {
  return VALID_SCOPES.filter(
    (s) => s !== DESTRUCTIVE_SCOPE || isOwnerRole(role),
  );
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionService: SubscriptionService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly sessions: McpSessionStore,
  ) {}

  /** Refuses roles that may not manage keys. */
  private assertKeyRole(role: string): void {
    if (!API_KEY_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'API_KEY_ROLE_REQUIRED',
        message: 'Only owners and managers can manage API keys.',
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
    const held = new Set(
      getEffectivePermissions(actor.role, actor.permissions),
    );
    const exceeding = permissions.filter((p) => !held.has(p));
    if (exceeding.length > 0) {
      throw new BadRequestException(
        `You cannot grant these permissions: ${exceeding.join(', ')}`,
      );
    }

    // `destructive` unlocks deletes/refunds with nobody watching (AI-01).
    const allowedScopes = new Set(grantableScopes(actor.role));
    const deniedScopes = scopes.filter((s) => !allowedScopes.has(s));
    if (deniedScopes.length > 0) {
      throw new BadRequestException(
        `You cannot grant these scopes: ${deniedScopes.join(', ')}`,
      );
    }
  }

  async generate(
    actor: ApiKeyActor,
    restaurantId: string,
    dto: CreateApiKeyDto,
  ): Promise<{ key: string; apiKey: Record<string, unknown> }> {
    await this.assertCanMint(actor, restaurantId, dto.scopes, dto.permissions);

    // Check max keys per business
    const existingCount = await this.prisma.apiKey.count({
      where: { restaurantId, isActive: true },
    });
    if (existingCount >= MAX_KEYS_DEFAULT) {
      throw new BadRequestException(
        `Maximum of ${MAX_KEYS_DEFAULT} active API keys per business`,
      );
    }

    // Generate key
    const rawKey = KEY_PREFIX + randomBytes(16).toString('hex');
    const keyHash = createHash('sha256').update(rawKey).digest('hex');
    const keyPrefix = rawKey.slice(0, 12);

    const apiKey = await this.prisma.apiKey.create({
      data: {
        name: dto.name,
        keyPrefix,
        keyHash,
        userId: actor.userId,
        restaurantId,
        scopes: dto.scopes,
        permissions: dto.permissions,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
      },
      select: KEY_SELECT,
    });

    return { key: rawKey, apiKey };
  }

  async validate(rawKey: string): Promise<ValidatedApiKey> {
    if (!rawKey.startsWith(KEY_PREFIX)) {
      throw new BadRequestException('Invalid API key format');
    }

    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    const apiKey = await this.prisma.apiKey.findUnique({
      where: { keyHash },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    });

    if (!apiKey) {
      throw new BadRequestException('Invalid API key');
    }

    return this.finalizeValidation(apiKey);
  }

  /** Liveness checks, the minter's current standing, and the usage stamp. */
  private async finalizeValidation(apiKey: {
    id: string;
    name: string;
    userId: string;
    restaurantId: string;
    scopes: string[];
    permissions: string[];
    rateLimit: number;
    isActive: boolean;
    expiresAt: Date | null;
    user: { name: string | null; email: string };
  }): Promise<ValidatedApiKey> {
    if (!apiKey.isActive) {
      throw new ForbiddenException('API key has been revoked');
    }

    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
      throw new ForbiddenException('API key has expired');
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

    if (!membership) {
      throw new ForbiddenException(
        'The member who created this API key no longer has access to the business',
      );
    }
    if (!API_KEY_ROLES.includes(membership.role)) {
      throw new ForbiddenException(
        'The member who created this API key no longer has a role that can hold API keys',
      );
    }
    if (isBusinessBlocked(business.status)) {
      throw new ForbiddenException(
        `This business is ${business.status}; its API keys are disabled`,
      );
    }
    if (!(await this.hasApiPlan(apiKey.restaurantId))) {
      throw new ForbiddenException(
        'API access is not included in this business’s plan',
      );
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

    // Update lastUsedAt (non-blocking)
    this.prisma.apiKey
      .update({
        where: { id: apiKey.id },
        data: { lastUsedAt: new Date() },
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
   * `generate` wins and the user sees a 400.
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
   * Owners see every key in the business (with who minted it) so they can
   * revoke a departed member's automation; everyone else sees their own.
   */
  async list(
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<Record<string, unknown>[]> {
    const ownerView = isOwnerRole(actor.role);
    const keys = await this.prisma.apiKey.findMany({
      where: ownerView
        ? { restaurantId }
        : { restaurantId, userId: actor.userId },
      select: {
        ...KEY_SELECT,
        userId: true,
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return keys;
  }

  /**
   * Owners may revoke any key in the business; managers only their own. The
   * lookup is scoped to `restaurantId`, so a key id from another business is a
   * 404 whoever asks.
   */
  async revoke(
    keyId: string,
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<void> {
    this.assertKeyRole(actor.role);
    const apiKey = await this.prisma.apiKey.findFirst({
      where: isOwnerRole(actor.role)
        ? { id: keyId, restaurantId }
        : { id: keyId, restaurantId, userId: actor.userId },
    });

    if (!apiKey) {
      throw new NotFoundException('API key not found');
    }

    await this.prisma.apiKey.update({
      where: { id: keyId },
      data: { isActive: false },
    });
    // Close its live MCP sessions now, including an open SSE stream that
    // would otherwise outlive the key until it next POSTs (L4).
    await this.sessions.closeForKey(keyId);
  }

  /** Rotation re-mints under the caller, so it is limited to their own keys. */
  async rotate(
    keyId: string,
    actor: ApiKeyActor,
    restaurantId: string,
  ): Promise<{ key: string; apiKey: Record<string, unknown> }> {
    this.assertKeyRole(actor.role);
    const existing = await this.prisma.apiKey.findFirst({
      where: { id: keyId, userId: actor.userId, restaurantId, isActive: true },
    });

    if (!existing) {
      throw new NotFoundException('API key not found or already revoked');
    }

    await this.assertCanMint(
      actor,
      restaurantId,
      existing.scopes,
      existing.permissions,
    );

    // Deactivate old key
    await this.prisma.apiKey.update({
      where: { id: keyId },
      data: { isActive: false },
    });
    await this.sessions.closeForKey(keyId);

    // Create new key with same config — re-checked against the caller's
    // current ceiling, so a rotation cannot carry forward a revoked grant.
    return this.generate(actor, existing.restaurantId, {
      name: existing.name,
      scopes: existing.scopes,
      permissions: existing.permissions,
      expiresAt: existing.expiresAt?.toISOString(),
    });
  }
}
